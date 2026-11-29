//! `$hilbert`, `$polar` and `$vbf` render without allocating, and `$polar`
//! renders each output the same whichever of the others is read.

mod block_common;

use block_common::*;
use serde_json::json;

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

fn port(module: &str, port: &str) -> serde_json::Value {
    json!({ "type": "cable", "module": module, "port": port, "lane": 0 })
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
    use modular_core::types::ProcessingMode::Block;
    let hz = |hz: f32| (hz / 261.625_58).log2();
    for (combine, shifted) in [("$sub", 470.0), ("$add", 410.0)] {
        let patch = assemble_settled(
            [
                ("tone", "$sine", json!({ "freq": hz(440.0) }), Block),
                ("shift", "$sine", json!({ "freq": hz(30.0) }), Block),
                (
                    "h",
                    "$hilbert",
                    json!({ "input": port("tone", "sin") }),
                    Block,
                ),
                (
                    "real",
                    "$mul",
                    json!({ "input": port("h", "real"), "factor": port("shift", "cos") }),
                    Block,
                ),
                (
                    "imag",
                    "$mul",
                    json!({ "input": port("h", "imag"), "factor": port("shift", "sin") }),
                    Block,
                ),
                (
                    "dut",
                    combine,
                    json!({ "input": port("real", "output"), "offset": port("imag", "output") }),
                    Block,
                ),
            ],
            [],
            Some(&[("dut", "output")]),
        );
        let dut = &patch.sampleables["dut"];
        let mut out = Vec::new();
        for _ in 0..1500 {
            for module in patch.sampleables.values() {
                module.start_block();
            }
            dut.ensure_processed_to(BLOCK_SIZE);
            out.extend((0..BLOCK_SIZE).map(|i| dut.get_value_at("output", 0, i)));
        }
        let tail = &out[48_000..];
        let level = tail.iter().fold(0.0f32, |peak, s| peak.max(s.abs()));
        assert!((level - 25.0).abs() < 0.5, "level {level}");
        let got = pitch(tail);
        assert!(
            (got - shifted).abs() < 0.5,
            "{combine}: {got} Hz, wanted {shifted}"
        );
    }
}
