//! `$bars` converts bar fractions to seconds and V/Oct frequency from the
//! transport clock, agrees bit-for-bit across block, per-sample and
//! connected-output paths, and stays allocation-free.

mod block_common;

use block_common::*;
use modular_core::types::{ProcessingMode, WellKnownModule};
use serde_json::{Value, json};

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

const C4_HZ: f32 = 261.625_58;
const MIN_SECONDS: f32 = 1e-4;
const MIN_HZ: f32 = 1e-4;

fn expected_voct(seconds: f32) -> f32 {
    let hz = (1.0 / seconds.max(MIN_SECONDS)).max(MIN_HZ);
    (hz / C4_HZ).log2()
}

fn cases() -> [Value; 3] {
    [
        json!({ "bars": poly_cable("src", LANES) }),
        json!({ "bars": cable("src", 2) }),
        json!({}),
    ]
}

fn render_with_clock(
    tempo: f64,
    numerator: u32,
    denominator: u32,
    params: Value,
    mode: ProcessingMode,
) -> (Vec<f32>, Vec<f32>) {
    let patch = assemble(
        [
            (
                WellKnownModule::RootClock.id(),
                "_clock",
                json!({
                    "tempo": tempo,
                    "numerator": numerator,
                    "denominator": denominator,
                }),
                ProcessingMode::Sample,
            ),
            ("dut", "$bars", params, mode),
        ],
        [],
    );
    for module in patch.sampleables.values() {
        module.start_block();
    }
    patch.sampleables["dut"].ensure_processed_to(BLOCK_SIZE);
    let dut = &patch.sampleables["dut"];
    let lanes = dut.port_lanes("seconds");
    assert_eq!(lanes, dut.port_lanes("freq"));
    let seconds = (0..lanes)
        .map(|lane| dut.get_value_at("seconds", lane, 0))
        .collect();
    let freq = (0..lanes)
        .map(|lane| dut.get_value_at("freq", lane, 0))
        .collect();
    (seconds, freq)
}

#[test]
fn converts_bars_at_transport_tempo_and_meter() {
    for mode in [ProcessingMode::Block, ProcessingMode::Sample] {
        // Default 1 bar at 120 BPM in 4/4 = 2.0 s, 0.5 Hz.
        let (sec, freq) = render_with_clock(120.0, 4, 4, json!({}), mode);
        assert_eq!(sec, vec![2.0]);
        assert!((freq[0] - expected_voct(2.0)).abs() < 1e-5);

        // Polyphonic fractions at 120 BPM in 4/4 (bar = 2 s).
        let (sec, freq) =
            render_with_clock(120.0, 4, 4, json!({ "bars": [0.25, 0.5, 1.0, 2.0] }), mode);
        let want_sec = [0.5_f32, 1.0, 2.0, 4.0];
        for (i, &w) in want_sec.iter().enumerate() {
            assert!((sec[i] - w).abs() < 1e-6, "lane {i}: {} vs {w}", sec[i]);
            assert!(
                (freq[i] - expected_voct(w)).abs() < 1e-5,
                "lane {i}: {} vs {}",
                freq[i],
                expected_voct(w)
            );
        }

        // 3/4 at 90 BPM: 3 quarter notes * 60 / 90 = 2.0 s per bar.
        let (sec, freq) = render_with_clock(90.0, 3, 4, json!({ "bars": 0.5 }), mode);
        assert!((sec[0] - 1.0).abs() < 1e-6);
        assert!((freq[0] - expected_voct(1.0)).abs() < 1e-5);

        // 6/8 at 150 BPM: 3 quarter notes * 60 / 150 = 1.2 s per bar.
        let (sec, freq) = render_with_clock(150.0, 6, 8, json!({ "bars": 1.0 }), mode);
        assert!((sec[0] - 1.2).abs() < 1e-6);
        assert!((freq[0] - expected_voct(1.2)).abs() < 1e-5);
    }
}

#[test]
fn clamps_non_positive_and_extreme_durations() {
    for mode in [ProcessingMode::Block, ProcessingMode::Sample] {
        let (sec, freq) = render_with_clock(120.0, 4, 4, json!({ "bars": [-2.0, 0.0, 1e9] }), mode);
        assert_eq!(sec[0], 0.0);
        assert_eq!(sec[1], 0.0);
        assert!(freq[0].is_finite());
        assert_eq!(freq[0], expected_voct(0.0));
        assert_eq!(freq[1], expected_voct(0.0));
        assert!(freq[2].is_finite());
        assert_eq!(freq[2], expected_voct(1e9 * 2.0));
        let (sec, freq) = render_with_clock(120.0, 4, 4, json!({ "bars": 3e38 }), mode);
        assert_eq!(sec[0], f32::MAX, "{mode:?}");
        assert_eq!(freq[0], expected_voct(f32::MAX), "{mode:?}");
    }
}

#[test]
fn paths_agree() {
    for params in cases() {
        for port in ["seconds", "freq"] {
            check_port_paths_agree("$bars", params.clone(), port);
        }
    }
}

#[test]
fn connections_agree() {
    check_connections_agree(
        "$bars",
        json!({ "bars": poly_cable("src", LANES) }),
        &["seconds", "freq"],
        0.0,
        0,
    );
}

#[test]
fn allocation_free() {
    for params in cases() {
        assert_eq!(allocations_while_rendering("$bars", params), 0);
    }
}
