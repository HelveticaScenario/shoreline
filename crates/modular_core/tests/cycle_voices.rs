//! `$cycle` voice allocation and onsets across patch updates.

use std::collections::HashMap;

use modular_core::patch::Patch;
use modular_core::types::SameIds;
use serde_json::{Value, json};

mod common;
use common::*;

#[test]
fn cycle_ps_cv_holds_during_rest_after_state_transfer() {
    // After a patch update (state transfer), a scale-degree sequencer's CV
    // output HOLDS the last active voltage during a rest; it does not drop
    // to 0 V. The `Seq` runtime keeps
    // `last_cv` per lane and only overwrites it while a voice is active;
    // `transfer_state_from` swaps the whole `SeqState`, so the held voltage
    // carries across the rebuild.
    //
    // Pattern `<0 ~>` in d#(min) alternates per cycle: degree 0 (D#4 = 0.25 V)
    // on cycle 0, a rest on cycle 1. At 48000 BPM / 4/4, one bar = 240 samples
    // at 48 kHz:
    //   Cycle 0 (samples 0..239):   degree 0, CV = 0.25 V (D#4)
    //   Cycle 1 (samples 240..479): rest, CV must HOLD at 0.25 V
    // Transfer state during cycle 1 (rest), run one frame, assert CV != 0.

    let graph = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
        ),
        (
            "seq",
            "$cycle",
            json!({ "pattern": sp_payload(&["<0 ~>"], "d#(min)", vec![]) }),
        ),
    ]);

    let old_patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Advance through cycle 0 (degree 0) into the start of cycle 1 (rest).
    // One bar = 240 samples; process 260 to sit well inside cycle 1.
    for _ in 0..260 {
        process_frame(&old_patch);
    }

    // D#4 in V/Oct: (63 - 60) / 12 = 0.25 V.
    let expected_voltage = 0.25f32;

    let old_cv = old_patch
        .sampleables
        .get("seq")
        .unwrap()
        .get_value_at("cv", 0, 0);

    // Sanity: the OLD module holds the last active voltage during the rest.
    assert!(
        (old_cv - expected_voltage).abs() < 0.01,
        "old module CV should hold {expected_voltage} V during rest, got {old_cv}"
    );

    // Replicate apply_patch_update's reuse path: build a fresh patch, transfer
    // state, reconnect, on_patch_update. NO ClearPatch / transport reset.
    let new_patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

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

    // Run ONE frame on the new patch — still in the rest period.
    process_frame(&new_patch);

    let new_cv = new_patch
        .sampleables
        .get("seq")
        .unwrap()
        .get_value_at("cv", 0, 0);

    // CV must still hold the previous active voltage, not collapse to 0.
    assert!(
        (new_cv - expected_voltage).abs() < 0.01,
        "after state transfer during rest, CV should hold {expected_voltage} V, got {new_cv}\n\
         (0.0 means last_cv was not preserved across state transfer)"
    );
}

// ─── $cycle voice leading, edge-triggered onsets, new-pattern voice stealing ──

/// Build a `$cycle` patch with optional explicit `lanes` and `playhead`.
/// A `Some(playhead)` overrides the clock connection with a constant position
/// (`Signal::Volts`, read with no smoothing), so a test can place the playhead
/// arbitrarily — including moving it backward across rebuild+transfer steps.
fn cycle_patch(pattern: Value, lanes: Option<u64>, playhead: Option<f64>) -> Patch {
    let mut params = serde_json::Map::new();
    params.insert("pattern".to_string(), pattern);
    if let Some(lane) = lanes {
        params.insert("lanes".to_string(), json!(lane));
    }
    if let Some(ph) = playhead {
        params.insert("playhead".to_string(), json!(ph));
    }
    let graph = make_graph(vec![
        (
            "ROOT_CLOCK",
            "_clock",
            json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
        ),
        ("seq", "$cycle", Value::Object(params)),
    ]);
    from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new()).expect("from_graph failed")
}

/// Replicate `apply_patch_update`'s reuse path: transfer state, reconnect,
/// `on_patch_update`. No ClearPatch / transport reset — so `prev_logical` and the
/// held voices carry from `old` into `new`, exactly as a live edit does.
fn transfer_into(new_patch: &Patch, old_patch: &Patch) {
    for (id, m) in &new_patch.sampleables {
        if let Some(old) = old_patch.sampleables.get(id) {
            m.transfer_state_from(old.as_ref(), &SameIds);
        }
    }
    for m in new_patch.sampleables.values() {
        m.connect(new_patch);
    }
    for m in new_patch.sampleables.values() {
        m.on_patch_update();
    }
}

/// Read lane `lane` of `port` on the `seq` module at the current frame.
fn seq_val(patch: &Patch, port: &str, lane: usize) -> f32 {
    patch
        .sampleables
        .get("seq")
        .unwrap()
        .get_value_at(port, lane, 0)
}

#[test]
fn cycle_swap_does_not_fire_in_progress_note_until_its_onset() {
    // A new pattern's note whose window already contains the playhead at swap
    // time must NOT fire mid-window — even with a free voice available
    // (lanes=2). It fires only when the playhead next crosses its onset.
    let a = cycle_patch(mini_payload("c4"), Some(2), None);
    for _ in 0..120 {
        process_frame(&a); // advance to mid-cycle 0 (playhead ~0.5)
    }
    let b = cycle_patch(mini_payload("e4"), Some(2), None);
    transfer_into(&b, &a);

    // Rest of cycle 0 after the swap: e4's window [0,1] already holds the
    // playhead, so no onset fires.
    let mut prev_hi = [false; 2];
    let mut onsets_cycle0 = 0;
    for _ in 0..100 {
        process_frame(&b);
        for (lane, prev) in prev_hi.iter_mut().enumerate() {
            let hi = seq_val(&b, "trig", lane) > 2.5;
            if hi && !*prev {
                onsets_cycle0 += 1;
            }
            *prev = hi;
        }
    }
    assert_eq!(
        onsets_cycle0, 0,
        "no onset should fire mid-window on a pattern swap (a free voice is present)"
    );

    // Cross into cycle 1: e4's real onset is crossed → it fires.
    let mut onsets_cycle1 = 0;
    for _ in 0..200 {
        process_frame(&b);
        for (lane, prev) in prev_hi.iter_mut().enumerate() {
            let hi = seq_val(&b, "trig", lane) > 2.5;
            if hi && !*prev {
                onsets_cycle1 += 1;
            }
            *prev = hi;
        }
    }
    assert!(
        onsets_cycle1 >= 1,
        "e4 must fire when the playhead crosses its onset in the next cycle"
    );
}

#[test]
fn cycle_swap_fires_new_onset_inside_old_pattern_span() {
    // `c4` has no window edge inside cycle 0, so the playhead runs through it
    // without entering any window. After a swap to `c4 e4`, e4's onset at 0.5
    // lies inside that edge-free stretch and must still fire when crossed.
    let a = cycle_patch(mini_payload("c4"), Some(1), None);
    for _ in 0..60 {
        process_frame(&a); // playhead ~0.25
    }
    let b = cycle_patch(mini_payload("c4 e4"), Some(1), None);
    transfer_into(&b, &a);

    let mut onsets = 0;
    let mut prev_hi = false;
    for _ in 0..100 {
        process_frame(&b); // through ~0.67
        let hi = seq_val(&b, "trig", 0) > 2.5;
        if hi && !prev_hi {
            onsets += 1;
        }
        prev_hi = hi;
    }
    assert_eq!(onsets, 1, "e4 must fire once when the playhead crosses 0.5");
    let cv = seq_val(&b, "cv", 0);
    assert!(
        (cv - 0.3333).abs() < 0.02,
        "cv should be e4 (~0.333 V), got {cv}"
    );
}

#[test]
fn cycle_onset_fires_on_backward_entry() {
    // The playhead is an arbitrary signal; a hap fires on ENTERING its window
    // from EITHER direction. `g4 c5`: g4 window [0,0.5], c5 window [0.5,1].
    // Frame 1 at playhead 0.6 plays c5. Frame 2 moves the playhead BACKWARD to
    // 0.4 — entering g4's window from the right — which must fire g4.
    let a = cycle_patch(mini_payload("g4 c5"), None, Some(0.6));
    process_frame(&a);
    let cv1 = seq_val(&a, "cv", 0);
    assert!(
        (cv1 - 1.0).abs() < 0.02,
        "frame 1 at playhead 0.6 should play c5 (1 V), got {cv1}"
    );

    let b = cycle_patch(mini_payload("g4 c5"), None, Some(0.4));
    transfer_into(&b, &a);
    process_frame(&b);
    let trig = seq_val(&b, "trig", 0);
    let cv2 = seq_val(&b, "cv", 0);
    assert!(
        trig > 2.5,
        "entering g4's window from the right (backward) must fire a trig, got {trig}"
    );
    assert!(
        (cv2 - 0.5833).abs() < 0.02,
        "cv should be g4 (~0.583 V) after backward entry, got {cv2}"
    );
}

#[test]
fn cycle_new_pattern_steals_orphaned_voice() {
    // An old long note (`c3/4`, 4-cycle) holds the only voice (lanes=1). After
    // swapping to `e4 g4`, the new onsets — which the playhead crosses in cycle 1
    // — must STEAL the lingering c3 voice rather than be dropped. Without stealing
    // the old c3 (-1 V) would keep sounding for four cycles.
    let a = cycle_patch(mini_payload("c3/4"), Some(1), None);
    for _ in 0..120 {
        process_frame(&a);
    }
    let cv0 = seq_val(&a, "cv", 0);
    assert!(
        (cv0 - (-1.0)).abs() < 0.02,
        "old c3/4 should sound at -1 V before the swap, got {cv0}"
    );

    let b = cycle_patch(mini_payload("e4 g4"), Some(1), None);
    transfer_into(&b, &a);

    // Advance through cycle 1; the new pattern's onsets steal the c3 voice.
    let mut saw_new_trig = false;
    let mut max_cv = f32::MIN;
    for _ in 0..240 {
        process_frame(&b);
        if seq_val(&b, "trig", 0) > 2.5 {
            saw_new_trig = true;
        }
        max_cv = max_cv.max(seq_val(&b, "cv", 0));
    }
    assert!(
        saw_new_trig,
        "the new pattern's onset must fire by stealing the orphaned c3 voice"
    );
    assert!(
        max_cv > 0.2,
        "cv must reach the new pattern's positive notes (e4/g4), got max {max_cv}"
    );
    assert!(
        seq_val(&b, "cv", 0) > -0.5,
        "the old c3 (-1 V) must no longer be sounding after the steal"
    );
}

#[test]
fn cycle_allocates_nearest_value_voice() {
    // Voice leading: `c4 c5, c5 c4` layers two mono lines so each half-cycle
    // boundary re-onsets one c4 and one c5. Nearest-value allocation keeps each
    // physical voice on its pitch across the boundary (the voice holding c4 takes
    // the new c4, etc.), so one lane stays ~0 V and the other ~1 V throughout.
    // Round-robin would swap the lanes every half cycle.
    let patch = cycle_patch(mini_payload("c4 c5, c5 c4"), None, None);

    let mut lane0 = [0f32; 2];
    let mut lane1 = [0f32; 2];
    for s in 1..=180 {
        process_frame(&patch);
        if s == 60 {
            // first half-slot [0,0.5]
            lane0[0] = seq_val(&patch, "cv", 0);
            lane1[0] = seq_val(&patch, "cv", 1);
        }
        if s == 180 {
            // second half-slot [0.5,1]
            lane0[1] = seq_val(&patch, "cv", 0);
            lane1[1] = seq_val(&patch, "cv", 1);
        }
    }
    let near0 = |v: f32| v.abs() < 0.05;
    let near1 = |v: f32| (v - 1.0).abs() < 0.05;
    let lane_a = near0(lane0[0]) && near0(lane0[1]) && near1(lane1[0]) && near1(lane1[1]);
    let lane_b = near1(lane0[0]) && near1(lane0[1]) && near0(lane1[0]) && near0(lane1[1]);
    assert!(
        lane_a || lane_b,
        "each voice must keep its pitch across the boundary (no lane swap): \
         lane0=[{},{}] lane1=[{},{}]",
        lane0[0],
        lane0[1],
        lane1[0],
        lane1[1]
    );
}

#[test]
fn cycle_simultaneous_identical_notes_keep_separate_voices() {
    // `c4,c4` layers two whole-cycle c4 haps. Both must get their own voice (two
    // active gates) — the joint nearest-value assignment must not collapse
    // identical-value simultaneous onsets onto one voice. Read after the
    // ~16-sample gate retrigger gap.
    let patch = cycle_patch(mini_payload("c4,c4"), None, None);
    for _ in 0..40 {
        process_frame(&patch);
    }
    let g0 = seq_val(&patch, "gate", 0);
    let g1 = seq_val(&patch, "gate", 1);
    assert!(
        g0 > 2.5 && g1 > 2.5,
        "both voices should be gated high for `c4,c4`: g0={g0} g1={g1}"
    );
}

#[test]
fn cycle_swap_to_same_note_does_not_retrigger() {
    // Editing a pattern while a note sounds must not re-trigger that note if the
    // new pattern keeps it (same window+value): the gate stays continuously high
    // and no fresh trig fires (a continuation, not a glitch).
    let a = cycle_patch(mini_payload("c4"), Some(1), None);
    for _ in 0..120 {
        process_frame(&a);
    }
    assert!(
        seq_val(&a, "gate", 0) > 2.5,
        "c4 should be sounding before the swap"
    );

    let b = cycle_patch(mini_payload("c4"), Some(1), None);
    transfer_into(&b, &a);

    let mut prev_hi = false;
    let mut new_onsets = 0;
    let mut gate_dropped = false;
    for _ in 0..100 {
        // rest of cycle 0 — the same note continues
        process_frame(&b);
        let hi = seq_val(&b, "trig", 0) > 2.5;
        if hi && !prev_hi {
            new_onsets += 1;
        }
        prev_hi = hi;
        if seq_val(&b, "gate", 0) < 2.5 {
            gate_dropped = true;
        }
    }
    assert_eq!(
        new_onsets, 0,
        "a continued note must not re-trigger on swap"
    );
    assert!(
        !gate_dropped,
        "the gate must stay high across the swap (no glitch)"
    );
}

#[test]
fn cycle_has_a_voice_for_every_onset() {
    // A note a change of speed cuts short still holds its voice to its end,
    // in its own cycle or a later one.
    for (source, onsets) in [
        ("c4*[1 2]", vec![0, 8, 16, 24]),
        ("c4*[1 2 4]", vec![0, 8, 12, 16, 24, 28]),
        ("<c4*[1 2] e4>", vec![0, 8, 16]),
        ("[c4/2]*[1 1], ~ [~ e4]", vec![0, 12, 28]),
        ("c4 e4*2 g4", vec![0, 5, 8, 11, 16, 21, 24, 27]),
    ] {
        let patch = from_graph(
            &make_graph(vec![
                (
                    "ROOT_CLOCK",
                    "_clock",
                    json!({ "tempo": 2400.0, "numerator": 4, "denominator": 4 }),
                ),
                ("seq", "$cycle", json!({ "pattern": mini_payload(source) })),
            ]),
            SAMPLE_RATE,
            TEST_BLOCK_SIZE,
            &HashMap::new(),
        )
        .expect("from_graph failed");
        let seq = patch.sampleables.get("seq").unwrap();
        let lanes = seq.port_lanes("trig");
        let mut high = vec![false; lanes];
        // The sixteenth of each trigger, over two 4800-sample bars.
        let mut heard: Vec<usize> = Vec::new();
        for frame in 0..9590 {
            process_frame(&patch);
            for (lane, high) in high.iter_mut().enumerate() {
                let now = seq.get_value_at("trig", lane, 0) > 2.5;
                if now && !*high {
                    heard.push((frame + 150) / 300);
                }
                *high = now;
            }
        }
        assert_eq!(heard, onsets, "{source} on {lanes} lanes");
    }
}
