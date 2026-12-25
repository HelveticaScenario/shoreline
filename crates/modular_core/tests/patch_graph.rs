//! Patches built from a `PatchGraph`: modules, params and cables, and the
//! wrapper state a patch update carries.

use std::collections::HashMap;

use modular_core::types::SameIds;
use serde_json::json;

mod common;
use common::*;

// ─── from_graph integration tests ────────────────────────────────────────────

#[test]
fn from_graph_creates_patch_with_modules() {
    let graph = make_graph(vec![
        ("osc1", "$sine", json!({ "freq": 0.0 })),
        ("osc2", "$saw", json!({ "freq": 1.0 })),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Both oscillators plus the hidden AudioIn
    assert!(patch.sampleables.contains_key("osc1"));
    assert!(patch.sampleables.contains_key("osc2"));
    assert!(patch.sampleables.contains_key("HIDDEN_AUDIO_IN"));
}

/// Poly reads cycle past a port's width; the physical-lane read the audio
/// device tap uses reports silence there instead.
#[test]
fn reads_cycle_past_port_width_unless_no_cycle() {
    let module = make_module("$signal", "sig", json!({ "value": [1.0, 2.0] }));
    module.start_block();
    module.ensure_processed();

    assert_eq!(module.port_lanes(DEFAULT_PORT), 2);
    assert_eq!(module.port_lanes("nonexistent"), 0);

    let cycling: Vec<f32> = (0..4)
        .map(|lane| module.get_value_at(DEFAULT_PORT, lane, 0))
        .collect();
    let physical: Vec<f32> = (0..4)
        .map(|lane| module.get_value_at_no_cycle(DEFAULT_PORT, lane, 0))
        .collect();

    for (lane, (&cycled, &expected)) in cycling.iter().zip([1.0, 2.0, 1.0, 2.0].iter()).enumerate()
    {
        assert!(
            approx_eq(cycled, expected, 1e-4),
            "cycling read of lane {lane} should be {expected}, got {cycled}"
        );
    }
    for (lane, (&physical, &expected)) in
        physical.iter().zip([1.0, 2.0, 0.0, 0.0].iter()).enumerate()
    {
        assert!(
            approx_eq(physical, expected, 1e-4),
            "non-cycling read of lane {lane} should be {expected}, got {physical}"
        );
    }

    assert_eq!(module.get_value_at_no_cycle("nonexistent", 0, 0), 0.0);
}

#[test]
fn from_graph_rejects_unknown_module_type() {
    let graph = make_graph(vec![("bad", "$nonexistent", json!({}))]);
    let result = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new());
    match result {
        Err(msg) => assert!(
            msg.contains("Unknown module type"),
            "error should mention unknown module type, got: {msg}"
        ),
        Ok(_) => panic!("expected error for unknown module type"),
    }
}

#[test]
fn from_graph_params_are_applied() {
    // `$add` with a constant input: 2.0 + 1.0 → output ≈ 3.0
    let graph = make_graph(vec![(
        "sas1",
        "$add",
        json!({ "input": 2.0, "offset": 1.0 }),
    )]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Let param smoothing converge
    for _ in 0..500 {
        process_frame(&patch);
    }

    let module = patch.sampleables.get("sas1").unwrap();
    let sample = module.get_value_at(DEFAULT_PORT, 0, 0);
    assert!(
        approx_eq(sample, 3.0, 0.15),
        "expected ~3.0 after param smoothing, got {sample}"
    );
}

#[test]
fn from_graph_cable_routing_sine_to_signal() {
    // Sine oscillator → $signal module via cable.
    // The $signal module passes its `value` input straight through.
    let graph = make_graph(vec![
        ("osc", "$sine", json!({ "freq": 0.0 })),
        (
            "sig",
            "$signal",
            json!({
                "value": { "type": "cable", "module": "osc", "port": "output", "lane": 0 }
            }),
        ),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Collect samples from the $signal module — it should reproduce the sine output
    let sig_module = patch.sampleables.get("sig").unwrap();
    let osc_module = patch.sampleables.get("osc").unwrap();

    let mut sig_samples = Vec::new();
    let mut osc_samples = Vec::new();
    for _ in 0..1000 {
        process_frame(&patch);
        sig_samples.push(sig_module.get_value_at(DEFAULT_PORT, 0, 0));
        osc_samples.push(osc_module.get_value_at(DEFAULT_PORT, 0, 0));
    }

    // The $signal output should match the oscillator's output exactly
    for (i, (s, o)) in sig_samples.iter().zip(osc_samples.iter()).enumerate() {
        assert!(
            approx_eq(*s, *o, 0.0001),
            "sample {i}: signal={s}, osc={o} — cable routing mismatch"
        );
    }

    // Verify the signal actually oscillates (not stuck at zero)
    let (mn, mx) = min_max(&sig_samples);
    assert!(mx > 4.0, "signal peak should be near +5V, got {mx}");
    assert!(mn < -4.0, "signal trough should be near -5V, got {mn}");
}

#[test]
fn from_graph_multi_module_osc_to_filter_to_mix() {
    // Build: sine oscillator → lowpass filter → mix → (read output)
    // The lowpass filter should attenuate high-frequency content.
    let graph = make_graph(vec![
        ("osc", "$sine", json!({ "freq": 3.0 })), // high freq ≈ 2093 Hz
        (
            "filt",
            "$lpf",
            json!({
                "input": { "type": "cable", "module": "osc", "port": "output", "lane": 0 },
                "cutoff": -2.0  // very low cutoff ≈ 65 Hz — should heavily attenuate
            }),
        ),
        (
            "mixer",
            "$mix",
            json!({
                "inputs": [
                    [{ "type": "cable", "module": "filt", "port": "12db", "lane": 0 }]
                ]
            }),
        ),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Also build a direct (unfiltered) patch for comparison
    let direct_graph = make_graph(vec![
        ("osc", "$sine", json!({ "freq": 3.0 })),
        (
            "mixer",
            "$mix",
            json!({
                "inputs": [
                    [{ "type": "cable", "module": "osc", "port": "output", "lane": 0 }]
                ]
            }),
        ),
    ]);
    let direct_patch = from_graph(&direct_graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Let filter settle
    for _ in 0..500 {
        process_frame(&patch);
        process_frame(&direct_patch);
    }

    // Collect filtered and direct samples
    let mut filtered = Vec::new();
    let mut direct = Vec::new();
    let mix_filtered = patch.sampleables.get("mixer").unwrap();
    let mix_direct = direct_patch.sampleables.get("mixer").unwrap();

    for _ in 0..2000 {
        process_frame(&patch);
        process_frame(&direct_patch);
        filtered.push(mix_filtered.get_value_at(DEFAULT_PORT, 0, 0));
        direct.push(mix_direct.get_value_at(DEFAULT_PORT, 0, 0));
    }

    // Direct signal should have significant amplitude
    let (_, direct_mx) = min_max(&direct);
    assert!(
        direct_mx > 3.0,
        "direct sine should be loud, peak={direct_mx}"
    );

    // Filtered signal should have significantly lower amplitude (LPF attenuates)
    let rms_filtered = (filtered.iter().map(|s| s * s).sum::<f32>() / filtered.len() as f32).sqrt();
    let rms_direct = (direct.iter().map(|s| s * s).sum::<f32>() / direct.len() as f32).sqrt();

    assert!(
        rms_filtered < rms_direct * 0.5,
        "filtered RMS ({rms_filtered:.3}) should be much less than direct RMS ({rms_direct:.3})"
    );
}

#[test]
fn from_graph_process_frame_advances_all_modules() {
    // Two independent oscillators at different frequencies — both should produce output
    let graph = make_graph(vec![
        ("fast", "$sine", json!({ "freq": 3.0 })),
        ("slow", "$sine", json!({ "freq": -3.0 })),
    ]);
    let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    for _ in 0..500 {
        process_frame(&patch);
    }

    let fast = patch.sampleables.get("fast").unwrap();
    let slow = patch.sampleables.get("slow").unwrap();

    let mut fast_samples = Vec::new();
    let mut slow_samples = Vec::new();
    for _ in 0..2000 {
        process_frame(&patch);
        fast_samples.push(fast.get_value_at(DEFAULT_PORT, 0, 0));
        slow_samples.push(slow.get_value_at(DEFAULT_PORT, 0, 0));
    }

    let (fast_mn, fast_mx) = min_max(&fast_samples);
    let (slow_mn, slow_mx) = min_max(&slow_samples);

    assert!(fast_mx > 4.0, "fast osc should oscillate, peak={fast_mx}");
    assert!(
        fast_mn < -4.0,
        "fast osc should oscillate, trough={fast_mn}"
    );
    assert!(slow_mx > 4.0, "slow osc should oscillate, peak={slow_mx}");
    assert!(
        slow_mn < -4.0,
        "slow osc should oscillate, trough={slow_mn}"
    );
}

// ─── transfer_state_from wrapper output tests ────────────────────────────────

#[test]
fn transfer_state_from_preserves_wrapper_outputs_for_feedback_cycles() {
    // In a feedback cycle, the module whose update() is entered second reads
    // the first module's wrapper outputs from the previous frame, so
    // transfer_state_from must carry those outputs over, or the loop sees a
    // one-sample discontinuity.
    //
    // Setup: an `$add` and an `$amp` wired in a feedback cycle:
    //   A = B + 1.0, B = A * 0.5, which settles at A = 2.0, B = 1.0.
    // After running for several frames, we transfer state to new modules
    // and check that running one frame doesn't inject a zero discontinuity:
    // a cycle partner reading 0.0 would output its own offset (1.0 for A,
    // 0.0 for B) instead of the steady-state value.

    let graph = make_graph(vec![
        (
            "a",
            "$add",
            json!({
                "input": { "type": "cable", "module": "b", "port": "output", "lane": 0 },
                "offset": 1.0
            }),
        ),
        (
            "b",
            "$amp",
            json!({
                "input": { "type": "cable", "module": "a", "port": "output", "lane": 0 },
                "factor": 2.5,  // gain = 2.5/5.0 = 0.5 so it converges
            }),
        ),
    ]);

    let old_patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Run 200 frames to reach steady state
    // With A adding 1.0 and B halving:
    //   A_out = 0.5 * B_out + 1.0
    //   B_out = 0.5 * A_out(prev_frame)
    // Steady state: A=2.0, B=1.0
    for _ in 0..200 {
        process_frame(&old_patch);
    }

    let old_a_output = old_patch
        .sampleables
        .get("a")
        .unwrap()
        .get_value_at(DEFAULT_PORT, 0, 0);
    let old_b_output = old_patch
        .sampleables
        .get("b")
        .unwrap()
        .get_value_at(DEFAULT_PORT, 0, 0);

    // Verify we're at steady state with non-zero values
    assert!(
        old_a_output.abs() > 0.5,
        "module A should have substantial output at steady state, got {old_a_output}"
    );
    assert!(
        old_b_output.abs() > 0.1,
        "module B should have non-zero output at steady state, got {old_b_output}"
    );

    // Build a new patch with identical graph and transfer state
    let new_patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");

    // Transfer state from old modules to new modules
    for (id, new_module) in &new_patch.sampleables {
        if let Some(old_module) = old_patch.sampleables.get(id) {
            new_module.transfer_state_from(old_module.as_ref(), &SameIds);
        }
    }

    // Reconnect (as apply_patch_update does)
    for module in new_patch.sampleables.values() {
        module.connect(&new_patch);
    }

    // Run ONE frame on the new patch — this is the transfer frame
    process_frame(&new_patch);

    let new_a_output = new_patch
        .sampleables
        .get("a")
        .unwrap()
        .get_value_at(DEFAULT_PORT, 0, 0);
    let new_b_output = new_patch
        .sampleables
        .get("b")
        .unwrap()
        .get_value_at(DEFAULT_PORT, 0, 0);

    // Both stay near their steady state (A = 2, B = 1). A module reading
    // zeros from its partner's wrapper falls to its own offset, a jump of
    // about 1.
    let a_delta = (new_a_output - old_a_output).abs();
    let b_delta = (new_b_output - old_b_output).abs();

    assert!(
        a_delta < 0.1,
        "module A output should be continuous across transfer.\n\
         Before: {old_a_output}, after: {new_a_output}, delta: {a_delta}\n\
         (large delta suggests wrapper outputs were not transferred)"
    );
    assert!(
        b_delta < 0.1,
        "module B output should be continuous across transfer.\n\
         Before: {old_b_output}, after: {new_b_output}, delta: {b_delta}\n\
         (large delta suggests wrapper outputs were not transferred)"
    );
}
