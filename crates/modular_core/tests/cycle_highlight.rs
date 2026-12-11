//! `$cycle` step highlights across patch updates.

use std::collections::HashMap;

use modular_core::types::SameIds;
use serde_json::json;

mod common;
use common::*;

// ─── Seq stale cached_hap survives transfer_state_from (highlight pin) ────────

/// Total active highlight spans across every pattern source in a snapshot.
fn pod_total_spans(pod: &modular_core::dsp::seq::SeqHighlightState) -> usize {
    (0..modular_core::dsp::seq::highlight::MAX_SEQ_SOURCES)
        .map(|i| pod.spans_for(i).len())
        .sum()
}

/// Number of pattern sources carrying at least one active span in a snapshot.
fn pod_active_sources(pod: &modular_core::dsp::seq::SeqHighlightState) -> usize {
    (0..modular_core::dsp::seq::highlight::MAX_SEQ_SOURCES)
        .filter(|&i| !pod.spans_for(i).is_empty())
        .count()
}

/// Snapshot a module's live step-highlight spans and return the total active
/// span count across all pattern sources.
fn total_highlight_spans(module: &dyn modular_core::types::Sampleable) -> usize {
    let mut pod = modular_core::dsp::seq::SeqHighlightState::default();
    module.write_module_state(&mut pod);
    pod_total_spans(&pod)
}

#[test]
fn seq_highlight_survives_state_transfer_from_single_to_multi_source() {
    // A held voice keeps its highlight across a state transfer that changes
    // the pattern's source count.
    //
    // On a live edit that turns `$cycle($('[0 1 2 3 4 5 6] 5'))` into the
    // chained `$cycle($('0 5').scale('c(maj)').trans('2 4'))`, patchSimilarityRemap reuses the
    // Seq module. apply_patch_update rebuilds it with FRESH multi-source params
    // (is_multi_source=true, per_source=2, a freshly baked multi-source
    // cached_haps), but transfer_state_from std::mem::swaps the OLD SeqState
    // (voices[].cached_hap holding a hap_index computed against the OLD
    // single-source pattern) into the new module.
    //
    // The held voice still satisfies cached.contains(raw) off its scalar
    // raw_begin/raw_end window, so it is not released and no fresh onset fires
    // mid-step. The OLD pattern packed 7 sub-haps into the left half, so the
    // voice latched on the trailing `5` carries a hap_index (>= 2) that is OUT
    // OF RANGE in the new 2-hap multi-source storage. The held note's geometry
    // (whole_begin=0.5, whole_end=1.0) IS present in the new pattern: it is
    // step 1 (`5 + 4 = 9`), at a different index. The highlight read
    // re-resolves the hap by that geometry, never by the transferred index.
    //
    // Immediately after transfer +
    // on_patch_update — with no ClearPatch / transport restart and a voice
    // still held — get_state yields NON-EMPTY pattern.0 AND pattern.1 spans
    // matching the step the voice is actually playing. No re-latch needed.
    // The equal-geometry single-source case is kept as a negative control.

    // --- Patch A: single-source $cycle($('[0 1 2 3 4 5 6] 5')). ---
    // The left group packs 7 sub-haps into 0.0..0.5; the trailing `5` occupies
    // 0.5..1.0. Latching on `5` gives a hap_index well past the 2 haps the new
    // multi-source pattern will hold, so the transferred index is out of range.
    let graph_a = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "seq",
            "$cycle",
            json!({ "pattern": mini_payload("[0 1 2 3 4 5 6] 5") }),
        ),
    ]);
    let old_patch = from_graph(&graph_a, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("A from_graph failed");

    // One bar = 240 samples. The trailing `5` covers 0.5..1.0 (samples
    // 120..240). Advance ~180 samples so the playhead sits at ~0.75, latching
    // the `5` hap (geometry whole_begin=0.5, whole_end=1.0).
    for _ in 0..180 {
        process_frame(&old_patch);
    }

    // Sanity: the OLD single-source module reports a non-empty highlight.
    let old_spans = total_highlight_spans(old_patch.sampleables.get("seq").unwrap().as_ref());
    assert!(
        old_spans > 0,
        "old single-source module should highlight the held `5` step; got {old_spans} spans"
    );

    // CV the held voice is producing. `5` is bare-number degree 5 → 5 V/oct.
    // We later confirm the read-only highlight resolver leaves it untouched.
    let old_cv = old_patch
        .sampleables
        .get("seq")
        .unwrap()
        .get_value_at("cv", 0, 0);

    // --- Patch B: chained $cycle($('0 5').scale('c(maj)').trans('2 4')) in c(maj). ---
    // 2 steps: step0 = 0+2 = 2, step1 = 5+4 = 9 — both non-rest degrees.
    // step1's geometry (0.5..1.0) matches the held voice's scalars; its
    // storage index (1) differs from the stale transferred index.
    let graph_b = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "seq",
            "$cycle",
            json!({ "pattern": sp_payload(&["0 5", "2 4"], "c(maj)", vec!["in"]) }),
        ),
    ]);
    let new_patch = from_graph(&graph_b, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("B from_graph failed");

    // Replicate apply_patch_update's reuse path: transfer state, reconnect,
    // on_patch_update. NO ClearPatch / transport reset.
    for (id, new_module) in &new_patch.sampleables {
        if let Some(old_module) = old_patch.sampleables.get(id) {
            new_module.transfer_state_from(old_module.as_ref(), &SameIds);
        }
    }
    for module in new_patch.sampleables.values() {
        module.connect(&new_patch);
    }
    for module in new_patch.sampleables.values() {
        module.on_patch_update();
    }

    // Run ONE frame on B — still mid-step (playhead ~0.75 in step 1), the
    // swapped voice is held off its scalar whole_begin/whole_end, so no fresh
    // onset fires this frame.
    process_frame(&new_patch);

    let seq_b = new_patch.sampleables.get("seq").unwrap();
    let mut healed_pod = modular_core::dsp::seq::SeqHighlightState::default();
    seq_b.write_module_state(&mut healed_pod);
    let healed_spans = pod_total_spans(&healed_pod);

    let healed_active_sources = pod_active_sources(&healed_pod);

    // Immediately after transfer (no restart), with a voice still
    // held off a stale/out-of-range hap_index, the highlight read self-heals
    // by geometry and surfaces the spans for the step actually playing.
    assert!(
        healed_spans > 0,
        "after state transfer with a held voice, the highlight should self-heal \
         (re-resolve the stale hap_index by geometry) and be NON-EMPTY. \
         Got total={healed_spans}, active sources={healed_active_sources}"
    );

    // Multi-source: both source 0 (`5`) and source 1 (`4`) — published under the
    // renderer keys `pattern.0`/`pattern.1` — contributed to the held step, so
    // both must carry spans.
    assert_eq!(
        healed_active_sources, 2,
        "expected two pattern sources to carry spans after the chained scale-pattern swap"
    );
    for source_idx in 0..2 {
        assert!(
            !healed_pod.spans_for(source_idx).is_empty(),
            "source {source_idx} (pattern.{source_idx}) should carry spans for the held step \
             after self-heal: {:?}",
            healed_pod.spans_for(source_idx)
        );
    }

    // Audio path untouched: get_state is read-only, so the held voice's CV is
    // still the value it was producing before (and after) the highlight read.
    // (`5` in c(maj) `$('0 5').scale('c(maj)').trans('2 4')` step1 = degree 9; we only check
    // the CV did not collapse to 0 — the resolver must not perturb voice
    // scalars.) The pre-transfer CV is the old single-source `5` = 5 V.
    let new_cv = seq_b.get_value_at("cv", 0, 0);
    assert!(
        new_cv.abs() > f32::EPSILON,
        "held voice CV should remain non-zero across the read-only highlight \
         resolve (audio path must be untouched); old_cv={old_cv}, new_cv={new_cv}"
    );

    // Negative control: an equal-geometry single-source re-run never had the
    // stale-index problem. Transferring into the SAME single-source pattern
    // keeps hap_index valid and highlight present — verifies the resolver's
    // trust-the-index fast path still works.
    let graph_c = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "seq",
            "$cycle",
            json!({ "pattern": mini_payload("[0 1 2 3 4 5 6] 5") }),
        ),
    ]);
    let ctrl_patch = from_graph(&graph_c, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("C from_graph failed");
    for (id, new_module) in &ctrl_patch.sampleables {
        if let Some(old_module) = old_patch.sampleables.get(id) {
            new_module.transfer_state_from(old_module.as_ref(), &SameIds);
        }
    }
    for module in ctrl_patch.sampleables.values() {
        module.connect(&ctrl_patch);
    }
    for module in ctrl_patch.sampleables.values() {
        module.on_patch_update();
    }
    process_frame(&ctrl_patch);
    let ctrl_spans = total_highlight_spans(ctrl_patch.sampleables.get("seq").unwrap().as_ref());
    assert!(
        ctrl_spans > 0,
        "equal-geometry single-source re-run should keep highlight (index still \
         valid, fast path); got {ctrl_spans}"
    );
}

// ─── Playhead position for `$grid` cursors ────────────────────────────────────

/// The position a module's live state publishes.
fn published_position(module: &dyn modular_core::types::Sampleable) -> Option<f64> {
    let mut pod = modular_core::dsp::seq::SeqHighlightState::default();
    module.write_module_state(&mut pod);
    pod.position
}

#[test]
fn cycle_publishes_the_playhead_it_last_played_at() {
    // One bar = 240 samples at this tempo, so the playhead moves 1/240 of a
    // cycle per sample.
    let graph = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "seq",
            "$cycle",
            json!({ "pattern": mini_payload("0 1 2 3") }),
        ),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");
    let seq = || patch.sampleables.get("seq").unwrap().as_ref();
    assert_eq!(published_position(seq()), None, "nothing has played yet");
    for _ in 0..180 {
        process_frame(&patch);
    }
    let position = published_position(seq()).expect("the cycle has played");
    assert!(
        (0.70..0.76).contains(&position),
        "180 of 240 samples into the first cycle, got {position}"
    );
    for _ in 0..240 {
        process_frame(&patch);
    }
    let later = published_position(seq()).expect("the cycle has played");
    assert!(
        (later - position - 1.0).abs() < 0.01,
        "a cycle later, got {later}"
    );
}
