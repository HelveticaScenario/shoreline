//! The oscillators, built from the module registry and read sample by sample.

use std::collections::HashMap;

use modular_core::types::SameIds;
use serde_json::{Value, json};

mod common;
use common::*;

// ─── Sine oscillator ─────────────────────────────────────────────────────────

#[test]
fn sine_produces_bipolar_output() {
    let osc = make_module("$sine", "sine-1", json!({ "freq": 0.0 }));
    // 0 V/oct ≈ C4 (261.63 Hz)

    let samples = collect_port(osc.as_ref(), SINE_PORT, 0, 1000);
    let (mn, mx) = min_max(&samples);

    // Sine output should swing ±5 V
    assert!(mx > 4.5, "peak should be close to +5V, got {mx}");
    assert!(mn < -4.5, "trough should be close to -5V, got {mn}");
}

/// Sample positions, interpolated between samples, where `samples` crosses
/// zero going up.
fn rising_zero_crossings(samples: &[f32]) -> Vec<f32> {
    samples
        .windows(2)
        .enumerate()
        .filter(|(_, w)| w[0] < 0.0 && w[1] >= 0.0)
        .map(|(i, w)| i as f32 + w[0] / (w[0] - w[1]))
        .collect()
}

#[test]
fn sine_at_0v_repeats_at_c4() {
    let osc = make_module("$sine", "sine-1", json!({ "freq": 0.0 }));
    let crossings = rising_zero_crossings(&collect_port(osc.as_ref(), SINE_PORT, 0, 10_000));
    let periods = (crossings.len() - 1) as f32;
    let period = (crossings[crossings.len() - 1] - crossings[0]) / periods;
    // 48 kHz / 261.6256 Hz
    assert!(approx_eq(period, 183.466, 0.01), "period {period} samples");
}

#[test]
fn sine_polyphonic() {
    let osc = make_module("$sine", "sine-1", json!({ "freq": [0.0, 1.0] }));

    let mut lanes = [Vec::new(), Vec::new()];
    let mut s = Stepper::new();
    for _ in 0..SAMPLE_RATE as usize {
        let slot = s.tick(osc.as_ref());
        for (lane, samples) in lanes.iter_mut().enumerate() {
            samples.push(osc.get_value_at(SINE_PORT, lane, slot));
        }
    }

    // One second of C4 (261.63 Hz) and C5 (523.25 Hz).
    let cycles = lanes.map(|samples| rising_zero_crossings(&samples).len());
    assert!(
        (261..=262).contains(&cycles[0]),
        "lane 0: {} cycles",
        cycles[0]
    );
    assert!(
        (523..=524).contains(&cycles[1]),
        "lane 1: {} cycles",
        cycles[1]
    );
}

// ─── Saw oscillator ──────────────────────────────────────────────────────────

#[test]
fn saw_produces_bipolar_output() {
    let osc = make_module("$saw", "saw-1", json!({ "freq": 0.0 }));

    let samples = collect_samples(osc.as_ref(), 1000);
    let (mn, mx) = min_max(&samples);

    assert!(mx > 4.0, "saw peak should be near +5V, got {mx}");
    assert!(mn < -4.0, "saw trough should be near -5V, got {mn}");
}

// ─── Pulse oscillator ────────────────────────────────────────────────────────

#[test]
fn pulse_produces_bipolar_output() {
    let osc = make_module("$pulse", "pulse-1", json!({ "freq": 0.0 }));

    let samples = collect_samples(osc.as_ref(), 1000);
    let (mn, mx) = min_max(&samples);

    assert!(mx > 4.0, "pulse peak should be near +5V, got {mx}");
    assert!(mn < -4.0, "pulse trough should be near -5V, got {mn}");
}

#[test]
fn pulse_width_sets_the_time_spent_high() {
    for (width, high) in [(1.0, 0.2), (2.5, 0.5), (4.0, 0.8)] {
        let osc = make_module("$pulse", "pulse-1", json!({ "freq": 0.0, "width": width }));
        // One second holds 261 whole periods of C4.
        let samples = collect_samples(osc.as_ref(), SAMPLE_RATE as usize);
        let duty = samples.iter().filter(|&&s| s > 0.0).count() as f32 / samples.len() as f32;
        assert!(
            approx_eq(duty, high, 0.02),
            "width {width}: high {duty} of the time, expected {high}"
        );
    }
}

#[test]
fn supersaw_saws_carry_across_a_patch_update() {
    // Supersaw's lane_state is a [voice][lane] matrix with a fixed row
    // stride, so the element-wise state transfer keeps every saw's runtime
    // state at its own coordinates: a stereo lane carries on from where it
    // was across an update, and a change of voice count keeps running.
    // A pinned seed places no saw on its wrap at the compared sample, where
    // a continuous saw still jumps. It is cleared when the test ends, as the
    // thread runs other tests next.
    struct PinnedSeed;
    impl Drop for PinnedSeed {
        fn drop(&mut self) {
            modular_core::dsp::utils::rng::TEST_SEED_BASE.set(None);
        }
    }
    modular_core::dsp::utils::rng::TEST_SEED_BASE.set(Some(1));
    let _pinned = PinnedSeed;
    let supersaw_params = |voices: u32, detune: f32| {
        json!({
            // Two notes (~C2): two stereo lanes, so a stride mismatch would
            // land a cell on another note's or side's coordinates.
            "freq": [-2.0, -1.9],
            "unison": voices,
            "detune": detune,
        })
    };
    let run = |before: Value, after: Value| {
        let old_graph = make_graph(vec![("ss", "$supersaw", before)]);
        let old_patch = from_graph(&old_graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
            .expect("from_graph failed");
        for _ in 0..4000 {
            process_frame(&old_patch);
        }
        let old_ss = old_patch.sampleables.get("ss").unwrap();
        let old_out: Vec<f32> = (0..4)
            .map(|lane| old_ss.get_value_at(DEFAULT_PORT, lane, 0))
            .collect();
        let new_graph = make_graph(vec![("ss", "$supersaw", after)]);
        let new_patch = from_graph(&new_graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
            .expect("from_graph failed");
        for (id, new_module) in &new_patch.sampleables {
            if let Some(old_module) = old_patch.sampleables.get(id) {
                new_module.transfer_state_from(old_module.as_ref(), &SameIds);
            }
        }
        new_patch.connect_all();
        process_frame(&new_patch);
        let new_ss = new_patch.sampleables.get("ss").unwrap();
        let new_out: Vec<f32> = (0..4)
            .map(|lane| new_ss.get_value_at(DEFAULT_PORT, lane, 0))
            .collect();
        (old_out, new_out)
    };

    let (before, after) = run(supersaw_params(5, 0.18), supersaw_params(5, 0.2));
    for (lane, (&b, &a)) in before.iter().zip(&after).enumerate() {
        assert!(
            (a - b).abs() < 0.5,
            "lane {lane} must be continuous across the transfer: {b} → {a}"
        );
    }

    let (_, after) = run(supersaw_params(5, 0.18), supersaw_params(7, 0.18));
    assert!(after.iter().all(|v| v.is_finite()), "{after:?}");
}
