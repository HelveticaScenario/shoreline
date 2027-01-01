//! `$hilbert`, `$polar`, `$vbf` and `$sine`'s quadrature pair, rendered as
//! modules in a patch.

mod block_common;

use block_common::*;
use modular_core::types::ProcessingMode;
use serde_json::{Value, json};

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

#[test]
fn allocation_free() {
    let cases = [
        ("$hilbert", json!({ "input": poly_cable("src", LANES) })),
        (
            "$polar",
            json!({ "x": poly_cable("src", LANES), "y": poly_cable("lfo", LANES) }),
        ),
        (
            "$vbf",
            json!({
                "input": poly_cable("src", LANES),
                "freq": poly_cable("lfo", LANES),
                "width": cable("lfo", 0),
                "resonance": 4.7,
                "ping": cable("src", 1),
            }),
        ),
    ];
    for (module, params) in cases {
        assert_eq!(allocations_while_rendering(module, params), 0, "{module}");
    }
}

#[test]
fn polar_outputs_render_the_same_whichever_others_are_read() {
    check_connections_agree(
        "$polar",
        json!({ "x": poly_cable("src", LANES), "y": poly_cable("lfo", LANES) }),
        &["magnitude", "phase"],
        0.0,
        0,
    );
}

/// `blocks` blocks of lane 0 of `dut`'s output `port`, from a patch of
/// `(id, module_type, params)` modules.
fn render_dut(modules: Vec<(&str, &str, Value)>, port: &str, blocks: usize) -> Vec<f32> {
    let patch = assemble_settled(
        modules
            .into_iter()
            .map(|(id, module_type, params)| (id, module_type, params, ProcessingMode::Block)),
        [],
        Some(&[("dut", port)]),
    );
    let dut = &patch.sampleables["dut"];
    let mut out = Vec::new();
    for _ in 0..blocks {
        for module in patch.sampleables.values() {
            module.start_block();
        }
        dut.ensure_processed_to(BLOCK_SIZE);
        out.extend((0..BLOCK_SIZE).map(|i| dut.get_value_at(port, 0, i)));
    }
    out
}

fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |peak, s| peak.max(s.abs()))
}

#[test]
fn polar_reads_a_point_as_distance_and_angle() {
    for (port, volts) in [("magnitude", 5.0f32), ("phase", 53.130_1 / 18.0)] {
        let point = vec![("dut", "$polar", json!({ "x": 3.0, "y": 4.0 }))];
        let out = render_dut(point, port, 1);
        assert!((out[0] - volts).abs() < 1e-4, "{port}: {}", out[0]);
    }
}

#[test]
fn a_ping_strikes_once_per_edge_about_equally_hard_at_every_pitch() {
    for freq in [-3.0, 0.0, 3.0] {
        let gate = json!({ "freq": hz_to_voct(1.0), "phaseOffset": 0.5 });
        let out = render_dut(
            vec![
                ("gate", "$pulse", gate),
                (
                    "dut",
                    "$vbf",
                    json!({ "input": 0.0, "freq": freq, "resonance": 4.0, "ping": port_cable("gate", "output", 0) }),
                ),
            ],
            "output",
            1500,
        );
        // Low for the first half of each second, high for the second half.
        for (n, cycle) in out.chunks(SAMPLE_RATE as usize).enumerate() {
            let (low, high) = cycle.split_at(23_900);
            assert!(
                peak(low) < 0.1,
                "{freq} V, cycle {n} sounds before its edge"
            );
            let level = peak(high);
            assert!(
                (4.0..8.0).contains(&level),
                "{freq} V, cycle {n}: {level} V"
            );
        }
    }
}

fn hz_to_voct(hz: f32) -> f32 {
    (hz / 261.625_58).log2()
}

/// Frequency of `samples` at `SAMPLE_RATE`, from its upward zero crossings.
fn pitch(samples: &[f32]) -> f32 {
    let crossings: Vec<f32> = samples
        .windows(2)
        .enumerate()
        .filter(|(_, w)| w[0] < 0.0 && w[1] >= 0.0)
        .map(|(i, w)| i as f32 + w[0] / (w[0] - w[1]))
        .collect();
    let span = crossings.last().unwrap() - crossings[0];
    SAMPLE_RATE * (crossings.len() - 1) as f32 / span
}

#[test]
fn hilbert_and_a_quadrature_sine_shift_a_tone() {
    let cable = |module: &str, port: &str| port_cable(module, port, 0);
    for (combine, shifted) in [("$sub", 470.0), ("$add", 410.0)] {
        let out = render_dut(
            vec![
                ("tone", "$sine", json!({ "freq": hz_to_voct(440.0) })),
                ("shift", "$sine", json!({ "freq": hz_to_voct(30.0) })),
                ("h", "$hilbert", json!({ "input": cable("tone", "sin") })),
                (
                    "real",
                    "$mul",
                    json!({ "input": cable("h", "real"), "factor": cable("shift", "cos") }),
                ),
                (
                    "imag",
                    "$mul",
                    json!({ "input": cable("h", "imag"), "factor": cable("shift", "sin") }),
                ),
                (
                    "dut",
                    combine,
                    json!({ "input": cable("real", "output"), "offset": cable("imag", "output") }),
                ),
            ],
            "output",
            1500,
        );
        let tail = &out[48_000..];
        let level = peak(tail);
        assert!((level - 25.0).abs() < 0.5, "level {level}");
        let got = pitch(tail);
        assert!(
            (got - shifted).abs() < 0.5,
            "{combine}: {got} Hz, wanted {shifted}"
        );
    }
}
