//! Level, pitch and sample-and-hold utilities, built from the module
//! registry and read sample by sample.

use std::collections::HashMap;

use modular_core::dsp::get_params_deserializers;
use modular_core::patch::Patch;
use modular_core::types::{PatchGraph, SameIds};
use serde_json::json;

mod common;
use common::*;

// ─── Gain stages ─────────────────────────────────────────────────────────────

#[test]
fn amp_scales_with_five_as_unity() {
    let amp = make_module("$amp", "amp-1", json!({ "input": 2.0, "factor": 2.5 }));
    let sample = settle_and_read(amp.as_ref(), 500);
    assert!(approx_eq(sample, 1.0, 1e-6), "expected 1.0, got {sample}");
}

#[test]
fn arithmetic_combines_input_and_operand() {
    for (module_type, operand, value, expected) in [
        ("$add", "offset", 2.0, 5.0),
        ("$sub", "offset", 2.0, 1.0),
        ("$mul", "factor", -2.0, -6.0),
        ("$div", "divisor", 2.0, 1.5),
        ("$div", "divisor", 0.0, 0.0),
        ("$exp", "exponent", 2.0, 9.0),
        ("$exp", "exponent", -1.0, 1.0),
    ] {
        let module = make_module(module_type, "op-1", json!({ "input": 3.0, operand: value }));
        let sample = settle_and_read(module.as_ref(), 500);
        assert!(
            approx_eq(sample, expected, 1e-6),
            "{module_type} 3 by {value}: expected {expected}, got {sample}"
        );
    }
}

#[test]
fn gain_follows_the_audio_taper() {
    // 12 dB per unit of level: 5 is unity, 4.5 is -6 dB, 4 is -12 dB, 5.5 is +6 dB,
    // 1 is -48 dB, 0 is silence and a negative level inverts.
    for (level, db) in [
        (5.0, 0.0),
        (4.5, -6.0),
        (4.0, -12.0),
        (5.5, 6.0),
        (1.0, -48.0),
    ] {
        let gain = make_module("$gain", "gain-1", json!({ "input": 1.0, "level": level }));
        let sample = settle_and_read(gain.as_ref(), 500);
        let expected = 10f32.powf(db / 20.0);
        assert!(
            approx_eq(sample, expected, expected * 1e-4),
            "level {level}: expected {expected}, got {sample}"
        );
    }
    let silent = make_module("$gain", "gain-1", json!({ "input": 1.0, "level": 0.0 }));
    assert_eq!(settle_and_read(silent.as_ref(), 500), 0.0);
    let inverted = make_module("$gain", "gain-1", json!({ "input": 1.0, "level": -5.0 }));
    assert!(approx_eq(
        settle_and_read(inverted.as_ref(), 500),
        -1.0,
        1e-5
    ));
}

#[test]
fn gain_curve_fades_to_silence_continuously() {
    let amp = |level: f32| {
        let gain = make_module("$gain", "gain-1", json!({ "input": 1.0, "level": level }));
        settle_and_read(gain.as_ref(), 500)
    };
    let mut prev = f32::INFINITY;
    for step in (0..=100).rev() {
        let level = step as f32 * 0.02;
        let sample = amp(level);
        assert!(
            sample <= prev,
            "not monotonic at {level}: {prev} -> {sample}"
        );
        prev = sample;
    }
    assert_eq!(prev, 0.0);
    // The linear fade meets the exponential at the knee, level 20 / (12 ln 10).
    let knee = 20.0 / (12.0 * std::f32::consts::LN_10);
    let (below, above) = (amp(knee - 1e-4), amp(knee + 1e-4));
    assert!(
        (above - below).abs() < 1e-6,
        "jump at the knee: {below} -> {above}"
    );
}

#[test]
fn crossfade_blends_and_holds_past_its_ends() {
    for (mix, expected) in [
        (0.0, 1.0),
        (1.25, 1.75),
        (5.0, 4.0),
        (-3.0, 1.0),
        (9.0, 4.0),
    ] {
        let fade = make_module(
            "$crossfade",
            "fade-1",
            json!({ "a": 1.0, "b": 4.0, "mix": mix }),
        );
        let sample = settle_and_read(fade.as_ref(), 500);
        assert!(
            approx_eq(sample, expected, 1e-6),
            "mix {mix}: expected {expected}, got {sample}"
        );
    }
}

// ─── Step sequencer ──────────────────────────────────────────────────────────

#[test]
fn inversion_adds_a_lane_and_raises_the_lowest_note() {
    let notes = [-1.0_f32, -8.0 / 12.0, -5.0 / 12.0];
    let module = make_module(
        "$inversion",
        "inv",
        json!({ "input": notes, "amount": 1.0 }),
    );
    let slot = Stepper::new().tick(module.as_ref());
    let mut sounding: Vec<f32> = (0..4)
        .filter(|&lane| module.get_value_at("level", lane, slot) == 5.0)
        .map(|lane| module.get_value_at("pitch", lane, slot))
        .collect();
    sounding.sort_by(f32::total_cmp);
    let expected = [-8.0 / 12.0, -5.0 / 12.0, 0.0];
    assert_eq!(sounding.len(), 3, "{sounding:?}");
    for (v, e) in sounding.iter().zip(expected) {
        assert!(approx_eq(*v, e, 1e-5), "{sounding:?}");
    }
}

#[test]
fn quantizer_hold_survives_state_transfer() {
    let c_major_triad = json!([0.0, 4.0 / 12.0, 7.0 / 12.0]);
    let old = make_module(
        "$quantizer",
        "q",
        json!({ "input": 4.0 / 12.0, "scale": c_major_triad, "gate": 5.0 }),
    );
    let mut stepper = Stepper::new();
    let mut slot = 0;
    for _ in 0..64 {
        slot = stepper.tick(old.as_ref());
    }
    assert!(approx_eq(
        old.get_value_at("pitch", 0, slot),
        4.0 / 12.0,
        1e-5
    ));

    // The rebuilt quantizer sees every gate low, so it must keep the note
    // chosen before the update rather than pass its new input through.
    let new = make_module(
        "$quantizer",
        "q",
        json!({ "input": 7.0 / 12.0, "scale": c_major_triad, "gate": 0.0 }),
    );
    new.transfer_state_from(old.as_ref(), &SameIds);
    let mut stepper = Stepper::new();
    for _ in 0..64 {
        let slot = stepper.tick(new.as_ref());
        let out = new.get_value_at("pitch", 0, slot);
        assert!(
            approx_eq(out, 4.0 / 12.0, 1e-5),
            "expected held E4, got {out}"
        );
        assert_eq!(
            new.get_value_at("trig", 0, slot),
            0.0,
            "hold must not trigger"
        );
    }
}

#[test]
fn step_rejects_empty_steps() {
    let deserializers = get_params_deserializers();
    let deserializer = deserializers
        .get("$step")
        .expect("no deserializer for $step");
    let result = deserializer(json!({ "steps": [], "next": 0.0 }));
    match result {
        Ok(_) => panic!("empty steps should be rejected"),
        Err(err) => {
            let errors = err.into_errors();
            assert!(
                errors
                    .iter()
                    .any(|e| e.message.contains("at least one step")),
                "error should mention 'at least one step', got: {:?}",
                errors.iter().map(|e| &e.message).collect::<Vec<_>>()
            );
        }
    }
}

// ─── Curve ───────────────────────────────────────────────────────────────────

#[test]
fn curve_raises_the_input_to_its_exponent_over_five_volts() {
    for (input, exp, expected) in [
        (3.0, 1.0, 3.0),
        (5.0, 3.0, 5.0),
        (2.5, 3.0, 0.625),
        (-2.5, 2.0, -1.25),
        (0.0, 3.0, 0.0),
        (1.0, 0.0, 5.0),
    ] {
        let m = make_module("$curve", "curve-1", json!({ "input": input, "exp": exp }));
        let sample = settle_and_read(m.as_ref(), 1);
        assert!(
            approx_eq(sample, expected, 1e-4),
            "{input} V to the power {exp}: expected {expected}, got {sample}"
        );
    }
}

// ─── $tah held voltage survives transfer_state_from ──────────────────────────

#[test]
fn tah_holds_voltage_across_state_transfer() {
    // A patch update reconstructs every module with empty outputs and carries
    // only `state` / `lane_state` over. `$tah`'s held voltage must therefore
    // live in per-lane state and be written to the output on every sample —
    // otherwise the held value collapses to 0 V for as long as the gate stays
    // high after the rebuild.

    // Replicates apply_patch_update's reuse path: fresh patch, transfer state,
    // reconnect, on_patch_update. No ClearPatch / transport reset.
    let rebuild = |graph: &PatchGraph, old: &Patch| -> Patch {
        let new_patch = from_graph(graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
            .expect("from_graph failed");
        for (id, new_module) in &new_patch.sampleables {
            if let Some(old_module) = old.sampleables.get(id) {
                new_module.transfer_state_from(old_module.as_ref(), &SameIds);
            }
        }
        for module in new_patch.sampleables.values() {
            module.connect(&new_patch);
        }
        for module in new_patch.sampleables.values() {
            module.on_patch_update();
        }
        new_patch
    };
    let read = |patch: &Patch| {
        patch
            .sampleables
            .get("tah")
            .unwrap()
            .get_value_at(DEFAULT_PORT, 0, 0)
    };

    // Gate low: the output tracks the input at 3 V.
    let tracking = make_graph(vec![("tah", "$tah", json!({ "input": 3.0, "gate": 0.0 }))]);
    let patch = from_graph(&tracking, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");
    for _ in 0..16 {
        process_frame(&patch);
    }
    assert!(
        approx_eq(read(&patch), 3.0, 0.001),
        "with the gate low the output should track the input (3 V), got {}",
        read(&patch)
    );

    // Patch update raises the gate: the tracked 3 V must be held.
    let holding = make_graph(vec![("tah", "$tah", json!({ "input": 3.0, "gate": 5.0 }))]);
    let patch = rebuild(&holding, &patch);
    for _ in 0..16 {
        process_frame(&patch);
    }
    assert!(
        approx_eq(read(&patch), 3.0, 0.001),
        "after the gate rises the output should hold 3 V, got {} \
         (0 V means the held value was not written to the reconstructed output)",
        read(&patch)
    );

    // A second patch update with the gate still high moves the input to 1 V.
    // No rising edge, so the output must keep holding the pre-update 3 V.
    let moved_input = make_graph(vec![("tah", "$tah", json!({ "input": 1.0, "gate": 5.0 }))]);
    let patch = rebuild(&moved_input, &patch);
    for _ in 0..16 {
        process_frame(&patch);
    }
    assert!(
        approx_eq(read(&patch), 3.0, 0.001),
        "a patch update while the gate is high must preserve the held 3 V, got {} \
         (1 V means the held value was resampled from the new input)",
        read(&patch)
    );
}

#[test]
fn eq_sections_accept_shared_and_per_lane_forms() {
    let deserializers = get_params_deserializers();
    let de = deserializers.get("$eq").unwrap();
    let shared = de(json!({ "input": 0.0, "sections": [{ "freq": "100hz", "gain": [1.0, 2.0] }] }))
        .expect("shared list; a poly gain sums to mono");
    assert_eq!(shared.lane_count, 1, "mono section params add no lanes");

    let per = de(json!({
        "input": 0.0,
        "sections": [[{ "freq": 0.0 }], [{ "freq": 1.0 }, { "type": "notch", "freq": 2.0 }], [{ "freq": 0.0 }]],
    }))
    .expect("per-lane lists");
    assert_eq!(per.lane_count, 3, "one lane per list");

    let empty = de(json!({ "input": 0.0 })).expect("sections are optional");
    assert_eq!(empty.lane_count, 1);
    assert!(de(json!({ "input": 0.0, "sections": [[{ "freq": 0.0 }], []] })).is_ok());
    assert!(de(json!({ "input": 0.0, "sections": [[{ "bogus": 0.0 }]] })).is_err());
    assert!(de(json!({ "input": 0.0, "sections": { "freq": 0.0 } })).is_err());
}
