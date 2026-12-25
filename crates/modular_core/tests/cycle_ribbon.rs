//! The `$cycle` ribbon loop window.

use std::collections::HashMap;

use modular_core::patch::Patch;
use serde_json::{Value, json};

mod common;
use common::*;

// ─── $cycle ribbon loop window ────────────────────────────────────────────────

/// Build a `$cycle` patch clocked at 48000 BPM 4/4 (240 samples per cycle),
/// optionally with a `ribbon: [offset, length]` window.
fn make_cycle_patch(pattern: Value, ribbon: Option<[u64; 2]>) -> Patch {
    make_cycle_patch_ribbon(
        pattern,
        ribbon.map(|[offset, length]| json!([offset, length])),
    )
}

/// Like [`make_cycle_patch`] but with a fractional `[offset, length]` ribbon.
fn make_cycle_patch_frac(pattern: Value, ribbon: [f64; 2]) -> Patch {
    let [offset, length] = ribbon;
    make_cycle_patch_ribbon(pattern, Some(json!([offset, length])))
}

fn make_cycle_patch_ribbon(pattern: Value, ribbon: Option<Value>) -> Patch {
    let mut params = serde_json::Map::new();
    params.insert("pattern".to_string(), pattern);
    if let Some(ribbon) = ribbon {
        params.insert("ribbon".to_string(), ribbon);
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

/// Sample `port` at the midpoint of cycles `0..num_cycles` (240 samples/cycle).
fn cycle_midpoint_values(patch: &Patch, port: &str, num_cycles: usize) -> Vec<f32> {
    const SPC: usize = 240;
    let targets: Vec<usize> = (0..num_cycles).map(|c| c * SPC + SPC / 2).collect();
    let total = *targets.last().unwrap();
    let mut out = Vec::with_capacity(num_cycles);
    let mut ti = 0;
    for s in 1..=total {
        process_frame(patch);
        if ti < targets.len() && targets[ti] == s {
            out.push(
                patch
                    .sampleables
                    .get("seq")
                    .unwrap()
                    .get_value_at(port, 0, 0),
            );
            ti += 1;
        }
    }
    out
}

/// Per-sample trace of `port` over `total_samples` frames.
fn cycle_port_trace(patch: &Patch, port: &str, total_samples: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(total_samples);
    for _ in 0..total_samples {
        process_frame(patch);
        out.push(
            patch
                .sampleables
                .get("seq")
                .unwrap()
                .get_value_at(port, 0, 0),
        );
    }
    out
}

#[test]
fn seq_ribbon_default_window_plays_pattern_through() {
    // Default ribbon [0, 1024]: the slowcat `<c4 e4 g4 b4>` advances every
    // cycle for the first 4 cycles (far inside the window), so all four
    // differ — identical to a direct pattern query, no early looping.
    let patch = make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), None);
    let cv = cycle_midpoint_values(&patch, "cv", 4);
    for i in 0..4 {
        for j in (i + 1)..4 {
            assert!(
                (cv[i] - cv[j]).abs() > 0.05,
                "default window should play 4 distinct cycles; cv[{i}]={} cv[{j}]={}",
                cv[i],
                cv[j]
            );
        }
    }
}

#[test]
fn seq_ribbon_loops_window() {
    // ribbon [0, 2] bakes only cycles 0,1 of `<c4 e4 g4 b4>`, then loops them:
    // clock cycles 2,3 replay baked cycles 0,1 instead of advancing to g4,b4.
    let looped = cycle_midpoint_values(
        &make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), Some([0, 2])),
        "cv",
        4,
    );
    assert!(
        (looped[0] - looped[1]).abs() > 0.05,
        "the window's two cycles differ: {} vs {}",
        looped[0],
        looped[1]
    );
    assert!(
        approx_eq(looped[2], looped[0], 0.01),
        "cycle 2 loops back to cycle 0: {} vs {}",
        looped[2],
        looped[0]
    );
    assert!(
        approx_eq(looped[3], looped[1], 0.01),
        "cycle 3 loops back to cycle 1: {} vs {}",
        looped[3],
        looped[1]
    );

    // Without the ribbon the same clock cycle 2 advances to a different note,
    // proving the ribbon — not the pattern — drives the loop.
    let unlooped = cycle_midpoint_values(
        &make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), None),
        "cv",
        4,
    );
    assert!(
        (looped[2] - unlooped[2]).abs() > 0.05,
        "ribbon changes cycle-2 output: looped {} vs default {}",
        looped[2],
        unlooped[2]
    );
}

#[test]
fn seq_ribbon_offset_window_plays_and_loops() {
    // ribbon [2, 2] bakes cycles 2,3 and loops them: clock cycle 0 plays the
    // pattern's cycle 2, clock cycle 1 plays cycle 3, then it repeats.
    let reference = cycle_midpoint_values(
        &make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), None),
        "cv",
        4,
    );
    let offset = cycle_midpoint_values(
        &make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), Some([2, 2])),
        "cv",
        4,
    );
    assert!(
        approx_eq(offset[0], reference[2], 0.01),
        "offset cycle 0 == pattern cycle 2: {} vs {}",
        offset[0],
        reference[2]
    );
    assert!(
        approx_eq(offset[1], reference[3], 0.01),
        "offset cycle 1 == pattern cycle 3: {} vs {}",
        offset[1],
        reference[3]
    );
    assert!(
        approx_eq(offset[2], offset[0], 0.01),
        "offset window loops: cycle 2 == cycle 0"
    );
    assert!(
        approx_eq(offset[3], offset[1], 0.01),
        "offset window loops: cycle 3 == cycle 1"
    );
}

#[test]
fn seq_ribbon_wrap_note_plays_full_length_then_releases_once() {
    // `c4/3` slows c4 over 3 cycles: onset at cycle 0, whole span [0, 3].
    // ribbon [0, 2] bakes cycles 0,1 only, so the note straddles the loop seam
    // at the start of clock cycle 2. It must keep sounding through cycle 2
    // (its full 3-cycle length, past the wrap), then release exactly once at
    // cycle 3 — never cut early, never stuck.
    let gate = cycle_port_trace(
        &make_cycle_patch(mini_payload("c4/3"), Some([0, 2])),
        "gate",
        4 * 240,
    );
    for (cyc, s) in [(0usize, 120usize), (1, 360), (2, 600)] {
        assert!(
            gate[s] > 2.5,
            "gate should be HIGH mid-cycle {cyc} (sample {s}) — note plays past the wrap, got {}",
            gate[s]
        );
    }
    assert!(
        gate[840] < 2.5,
        "gate should be LOW mid-cycle 3 — the note released, got {}",
        gate[840]
    );

    // The looped slot re-presents the same onset hap at the seam (clock cycle
    // 2 maps back to baked cycle 0), but a note longer than the window must
    // NOT re-trigger while it is still sounding: exactly one onset over the
    // three cycles it plays.
    let trig = cycle_port_trace(
        &make_cycle_patch(mini_payload("c4/3"), Some([0, 2])),
        "trig",
        3 * 240,
    );
    let mut onsets = 0;
    let mut prev_high = false;
    for &v in &trig {
        let high = v > 2.5;
        if high && !prev_high {
            onsets += 1;
        }
        prev_high = high;
    }
    assert_eq!(
        onsets, 1,
        "a note longer than the window fires exactly one onset while sounding (no seam re-trigger)"
    );
}

#[test]
fn seq_ribbon_rejects_invalid_bounds() {
    let attempt = |ribbon: Value| {
        let graph = make_graph(vec![
            (
                "ROOT_CLOCK",
                "_clock",
                json!({ "tempo": 48000.0, "numerator": 4, "denominator": 4 }),
            ),
            (
                "seq",
                "$cycle",
                json!({ "pattern": mini_payload("c4 e4"), "ribbon": ribbon }),
            ),
        ]);
        from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
    };

    match attempt(json!([0, 0])) {
        Err(msg) => assert!(
            msg.contains("ribbon loop length must be greater than 0"),
            "got: {msg}"
        ),
        Ok(_) => panic!("expected error for zero ribbon length"),
    }
    match attempt(json!([0, 9000])) {
        Err(msg) => assert!(msg.contains("8192 cycles or fewer"), "got: {msg}"),
        Ok(_) => panic!("expected error for over-cap ribbon length"),
    }
    match attempt(json!([2_000_000, 4])) {
        Err(msg) => assert!(msg.contains("ribbon offset must be"), "got: {msg}"),
        Ok(_) => panic!("expected error for over-cap ribbon offset"),
    }
    // A negative offset is now rejected by the bounds hook (not structurally,
    // since `f64` accepts it).
    match attempt(json!([-1, 4])) {
        Err(msg) => assert!(
            msg.contains("ribbon offset must be 0 or greater"),
            "got: {msg}"
        ),
        Ok(_) => panic!("expected error for negative ribbon offset"),
    }
    // Fractional values are now VALID — a fractional window is the whole point.
    assert!(
        attempt(json!([0.5, 4])).is_ok(),
        "fractional ribbon must be accepted"
    );
}

/// Count low→high transitions in a port trace.
fn rising_edges(trace: &[f32]) -> usize {
    let mut n = 0;
    let mut prev = false;
    for &v in trace {
        let high = v > 2.5;
        if high && !prev {
            n += 1;
        }
        prev = high;
    }
    n
}

/// For a `$cycle` patch: gate state at each cycle midpoint (`true` = sounding)
/// and the trig onset count over `cycles`. (A trig onset leads its gate rising
/// edge by the min-gate hold, so terminate the trace in a silent stretch to
/// keep the onset count free of boundary-straddle artifacts.)
fn cycle_gate_and_onsets(pattern: &str, ribbon: [u64; 2], cycles: usize) -> (Vec<bool>, usize) {
    const SPC: usize = 240;
    let gate = cycle_port_trace(
        &make_cycle_patch(mini_payload(pattern), Some(ribbon)),
        "gate",
        cycles * SPC,
    );
    let trig = cycle_port_trace(
        &make_cycle_patch(mini_payload(pattern), Some(ribbon)),
        "trig",
        cycles * SPC,
    );
    let mids = (0..cycles).map(|c| gate[c * SPC + SPC / 2] > 2.5).collect();
    (mids, rising_edges(&trig))
}

/// A note LONGER than the ribbon window plays its full length, then goes
/// silent until the window's loop point realigns with the onset — a
/// deterministic gap, never a stuck note, a double-trigger, or an early cut.
///
/// The onset hap lives only at baked cycle `offset` (slot 0), which recurs
/// every `length` clock cycles. `c4/3` (3-cycle note) in a 2-cycle window
/// releases at clock cycle 3, but slot 0 next comes around at clock cycle 4,
/// so it re-onsets there: 3 cycles sounding + 1 cycle gap, period 4.
#[test]
fn seq_ribbon_note_longer_than_window_plays_full_then_gaps() {
    // Trace 11 cycles — ends in the third gap, so the next group's onset is
    // outside the window and the onset count is exactly one-per-group.
    let (mids, onsets) = cycle_gate_and_onsets("c4/3", [0, 2], 11);
    let expected = [
        true, true, true, false, // sound 0,1,2; gap 3
        true, true, true, false, // sound 4,5,6; gap 7
        true, true, true, // sound 8,9,10  (gap 11 not traced)
    ];
    assert_eq!(
        mids, expected,
        "3-cycle note in a 2-cycle window: 3 sounding + 1 gap, period 4"
    );
    // Three sounding groups, one onset each — no seam re-trigger while a note
    // is still sounding, no double-fire.
    assert_eq!(onsets, 3, "exactly one onset per sounding group");
}

/// A note whose length divides the ribbon window loops with NO gap: it
/// re-articulates exactly at the loop point (a fresh trig each lap), and the
/// gate is continuous across cycle midpoints. `c4/2` (2-cycle note, window 2)
/// and `c4/4` (4-cycle note, window 2 — 4 % 2 == 0) both loop seamlessly.
#[test]
fn seq_ribbon_note_dividing_window_loops_seamlessly() {
    let (mids2, onsets2) = cycle_gate_and_onsets("c4/2", [0, 2], 8);
    assert!(
        mids2.iter().all(|&g| g),
        "2-cycle note in a 2-cycle window sounds at every cycle midpoint (no gap): {mids2:?}"
    );
    // Re-articulates each lap (a fresh trig per loop) rather than holding one
    // gate forever — looping a held note re-triggers it.
    assert!(
        onsets2 >= 3,
        "re-triggers once per 2-cycle loop over 8 cycles: {onsets2}"
    );

    let (mids4, _) = cycle_gate_and_onsets("c4/4", [0, 2], 8);
    assert!(
        mids4.iter().all(|&g| g),
        "4-cycle note (4 % 2 == 0) also loops with no gap: {mids4:?}"
    );
}

/// A note whose part covers the ENTIRE ribbon window re-articulates on every
/// lap: crossing the seam is a fresh pass through the window, so the onset
/// fires once per lap, not only on the first.
#[test]
fn seq_ribbon_whole_window_note_retriggers_every_lap() {
    const SPC: usize = 240;
    // `c4` fills the [0, 1] window exactly — the folded playhead never leaves
    // the hap's part.
    let gate = cycle_port_trace(
        &make_cycle_patch(mini_payload("c4"), Some([0, 1])),
        "gate",
        4 * SPC,
    );
    for c in 0..4 {
        assert!(
            gate[c * SPC + SPC / 2] > 2.5,
            "whole-window note sounds at every cycle midpoint, silent at cycle {c}"
        );
    }
    // End the trig trace mid-lap so no seam onset straddles the boundary.
    let trig = cycle_port_trace(
        &make_cycle_patch(mini_payload("c4"), Some([0, 1])),
        "trig",
        3 * SPC + SPC / 2,
    );
    assert_eq!(rising_edges(&trig), 4, "one onset per lap over 4 laps");

    // Same invariant with a fractional window: "c4 e4" folded into [0, 0.5]
    // plays only c4, whose part fills the window — one onset per half-cycle lap.
    let trig = cycle_port_trace(
        &make_cycle_patch_frac(mini_payload("c4 e4"), [0.0, 0.5]),
        "trig",
        3 * SPC / 2 + SPC / 4,
    );
    assert_eq!(
        rising_edges(&trig),
        4,
        "one onset per half-cycle lap over 4 laps"
    );
}

/// True if any sample in `trace` is within `eps` of `target`.
fn trace_contains(trace: &[f32], target: f32, eps: f32) -> bool {
    trace.iter().any(|&v| (v - target).abs() < eps)
}

/// A fractional ribbon LENGTH defines a loop window whose seam falls mid-cycle.
/// `ribbon:[0, 1.5]` bakes the slice of cycles 0 and 1 the window touches and
/// loops with period 1.5 cycles (360 samples): the slowcat only ever plays its
/// cycle-0 (`c4`) and cycle-1 (`e4`) notes — never cycle 2 (`g4`) or cycle 3
/// (`b4`) — and the cv trace repeats every 1.5 cycles in steady state.
#[test]
fn seq_ribbon_fractional_length_loops() {
    const SPC: usize = 240;
    // Reference voltages for the slowcat's first four cycles.
    let notes = cycle_midpoint_values(
        &make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), None),
        "cv",
        4,
    );
    let (c4, e4, g4, b4) = (notes[0], notes[1], notes[2], notes[3]);

    let trace = cycle_port_trace(
        &make_cycle_patch_frac(mini_payload("<c4 e4 g4 b4>"), [0.0, 1.5]),
        "cv",
        9 * SPC,
    );

    // The window plays both of the cycles it touches...
    assert!(
        trace_contains(&trace, c4, 0.01),
        "window plays cycle 0 (c4)"
    );
    assert!(
        trace_contains(&trace, e4, 0.01),
        "window plays cycle 1 (e4)"
    );
    // ...and never the cycles beyond it.
    assert!(
        !trace_contains(&trace, g4, 0.01),
        "fractional window [0,1.5) never reaches cycle 2 (g4)"
    );
    assert!(
        !trace_contains(&trace, b4, 0.01),
        "fractional window [0,1.5) never reaches cycle 3 (b4)"
    );

    // Loops with period 1.5 cycles (360 samples), checked in steady state
    // (after the first 4 cycles of warm-up).
    let period = 360; // 1.5 * 240
    for s in (4 * SPC)..(6 * SPC) {
        assert!(
            approx_eq(trace[s], trace[s + period], 0.01),
            "cv repeats every 1.5 cycles: sample {s}={} vs {}={}",
            trace[s],
            s + period,
            trace[s + period]
        );
    }
}

/// A fractional ribbon OFFSET starts the loop window partway into the pattern.
/// `ribbon:[0.5, 2]` covers pattern positions [0.5, 2.5): cycle 0's second
/// half, all of cycle 1, and cycle 2's first half — so the slowcat plays `c4`,
/// `e4` AND `g4` (reaching into cycle 2, which an integer `[0,2]` window never
/// would), but never cycle 3's `b4`. It loops with period 2 cycles.
#[test]
fn seq_ribbon_fractional_offset_window() {
    const SPC: usize = 240;
    let notes = cycle_midpoint_values(
        &make_cycle_patch(mini_payload("<c4 e4 g4 b4>"), None),
        "cv",
        4,
    );
    let (c4, e4, g4, b4) = (notes[0], notes[1], notes[2], notes[3]);

    let trace = cycle_port_trace(
        &make_cycle_patch_frac(mini_payload("<c4 e4 g4 b4>"), [0.5, 2.0]),
        "cv",
        8 * SPC,
    );

    assert!(
        trace_contains(&trace, c4, 0.01),
        "window includes cycle 0 (c4)"
    );
    assert!(
        trace_contains(&trace, e4, 0.01),
        "window includes cycle 1 (e4)"
    );
    assert!(
        trace_contains(&trace, g4, 0.01),
        "fractional offset 0.5 reaches into cycle 2 (g4)"
    );
    assert!(
        !trace_contains(&trace, b4, 0.01),
        "window [0.5,2.5) never reaches cycle 3 (b4)"
    );

    // Loops with period 2 cycles (480 samples) in steady state.
    for s in (4 * SPC)..(6 * SPC) {
        assert!(
            approx_eq(trace[s], trace[s + 2 * SPC], 0.01),
            "cv repeats every 2 cycles: sample {s} vs {}",
            s + 2 * SPC
        );
    }
}
