//! `$keyframes` interpolation and curves.

use std::collections::HashMap;

use modular_core::dsp::get_params_deserializers;
use serde_json::{Value, json};

mod common;
use common::*;

// ─── $keyframes playhead boundaries ──────────────────────────────────────────

/// Helper: run the module past initial param smoothing, then read lane 0.
fn track_value_at(playhead: f32, keyframes: serde_json::Value) -> f32 {
    let m = make_module(
        "$keyframes",
        "track-1",
        json!({ "playhead": playhead, "keyframes": keyframes }),
    );
    settle_and_read(m.as_ref(), 500)
}

#[test]
fn track_first_keyframe_at_time_0_with_playhead_0() {
    let v = track_value_at(0.0, json!([[1.0, 0.0], [5.0, 1.0]]));
    assert!(approx_eq(v, 1.0, 0.01), "expected 1.0, got {v}");
}

#[test]
fn track_midpoint_interpolates_linearly() {
    let v = track_value_at(0.5, json!([[1.0, 0.0], [5.0, 0.5], [3.0, 1.0]]));
    assert!(approx_eq(v, 5.0, 0.01), "expected 5.0, got {v}");
}

#[test]
fn track_nears_the_last_keyframe_at_the_end_of_a_pass() {
    let v = track_value_at(0.999, json!([[1.0, 0.0], [5.0, 1.0]]));
    assert!(approx_eq(v, 5.0, 0.01), "expected ~5.0, got {v}");
}

#[test]
fn track_starts_again_at_each_whole_number() {
    let frames = json!([[1.0, 0.0], [5.0, 1.0]]);
    for (playhead, want) in [(1.0, 1.0), (1.5, 3.0), (2.25, 2.0), (-0.25, 4.0)] {
        let v = track_value_at(playhead, frames.clone());
        assert!(
            approx_eq(v, want, 0.01),
            "at {playhead}: expected {want}, got {v}"
        );
    }
}

#[test]
fn track_bare_values_spread_evenly() {
    let frames = json!([0.0, 3.0, 4.0, 2.0]);
    for (t, want) in [
        (0.0, 0.0),
        (1.0 / 3.0, 3.0),
        (0.5, 3.5),
        (2.0 / 3.0, 4.0),
        (0.9995, 2.0),
    ] {
        let v = track_value_at(t, frames.clone());
        assert!(approx_eq(v, want, 0.01), "at {t}: expected {want}, got {v}");
    }
}

#[test]
fn track_untimed_keyframes_spread_between_timed_neighbours() {
    // Positions resolve to 0, 0.5, 0.75, 1.
    let frames = json!([0.0, [4.0, 0.5], 2.0, [0.0]]);
    let v = track_value_at(0.75, frames.clone());
    assert!(approx_eq(v, 2.0, 0.01), "expected 2.0, got {v}");
    let v = track_value_at(0.625, frames);
    assert!(approx_eq(v, 3.0, 0.01), "expected 3.0, got {v}");
}

#[test]
fn track_keyframes_at_one_position_jump() {
    // Hold 1 until 0.5, jump to 4, then ramp to 0.
    let frames = json!([[1.0, 0.0], [1.0, 0.5], [4.0, 0.5], [0.0, 1.0]]);
    for (t, want) in [(0.25, 1.0), (0.4999, 1.0), (0.5, 4.0), (0.75, 2.0)] {
        let v = track_value_at(t, frames.clone());
        assert!(approx_eq(v, want, 0.01), "at {t}: expected {want}, got {v}");
    }
}

/// Each of `lanes` lanes' value at `playhead`.
fn track_with(playhead: f32, lanes: usize, params: serde_json::Value) -> Vec<f32> {
    let mut params = params;
    params["playhead"] = json!(playhead);
    let m = make_module("$keyframes", "track-curve", params);
    (0..lanes)
        .map(|l| *collect_lane(m.as_ref(), l, 10).last().unwrap())
        .collect()
}

/// A full bend over a 0 → 4 V segment, halfway in time: the parabola t².
const FULL_BEND_HALFWAY: f32 = 4.0 * 0.25;

#[test]
fn track_bend_starts_slowly_when_positive_and_fast_when_negative() {
    let full = FULL_BEND_HALFWAY;
    for (bend, want) in [(0.0, 2.0), (5.0, full), (-5.0, 4.0 - full), (9.0, full)] {
        let v = track_value_at(0.25, json!([[0.0, 0.0, bend], [4.0, 0.5], [4.0, 1.0]]));
        assert!(
            approx_eq(v, want, 0.01),
            "bend {bend}: expected {want}, got {v}"
        );
    }
}

/// The cubic `[5, 5, 0, 0]` over 0 → 4 V a quarter of the way in time.
const CUBIC_UP_QUARTER: f32 = 5.44;

#[test]
fn track_bezier_curves_follow_their_handles() {
    for (curve, t, want) in [
        // A zero-length quadratic control point sits on the line.
        (json!([0.0, 3.0]), 0.25, 1.0),
        // Straight up from the line's middle by 10 V, at s = 0.5 halfway
        // in time: 2 + 10 / 2.
        (json!([5.0, 0.0]), 0.5, 7.0),
        // Flat handles 0.42 of the segment long are CSS ease-in-out:
        // halfway is halfway.
        (json!([2.1, 0.0, 2.1, 0.0]), 0.5, 2.0),
        // A start handle straight up 10 V, the end handle on its keyframe:
        // far above the line's 1 V a quarter of the way along.
        (json!([5.0, 5.0, 0.0, 0.0]), 0.25, CUBIC_UP_QUARTER),
    ] {
        let v = track_value_at(t, json!([[0.0, 0.0, curve], [4.0, 1.0]]));
        assert!(
            approx_eq(v, want, 0.01),
            "{curve} at {t}: expected {want}, got {v}"
        );
    }
}

#[test]
fn track_wrap_curves_from_the_last_keyframe_into_the_first() {
    // Keyframes 4 at 0.25 and 0 at 0.75: the wrap segment runs 0.75 → 1.25.
    let frames = json!([[4.0, 0.25], [0.0, 0.75]]);
    let at = |playhead: f32, wrap: bool| {
        track_with(
            playhead,
            1,
            json!({ "keyframes": frames.clone(), "wrap": wrap }),
        )[0]
    };
    assert!(
        approx_eq(at(1.0, true), 2.0, 0.01),
        "halfway across the loop"
    );
    assert!(approx_eq(at(0.125, true), 3.0, 0.01), "before the first");
    assert!(approx_eq(at(0.125, false), 4.0, 0.01), "holds without wrap");
    assert!(approx_eq(at(0.875, false), 0.0, 0.01), "holds without wrap");
    let curved = track_with(
        1.0,
        1,
        json!({ "keyframes": [[4.0, 0.25], [0.0, 0.75, 5.0]], "wrap": true }),
    )[0];
    assert!(
        approx_eq(curved, 1.0, 0.01),
        "last keyframe's curve shapes it: expected 1.0, got {curved}"
    );
}

#[test]
fn track_handles_bulge_a_flat_segment_and_overshoot() {
    // Both handles straight up 10 V over a flat 2 V segment peak at
    // 2 + 0.75 × 10 halfway.
    let v = track_value_at(0.5, json!([[2.0, 0.0, [5.0, 5.0, 5.0, 5.0]], [2.0, 1.0]]));
    assert!(approx_eq(v, 9.5, 0.01), "expected 9.5, got {v}");
    // The end handle points up and back, so the curve rises past 4 V before
    // it lands.
    let frames = json!([[0.0, 0.0, [0.0, 0.0, 5.0, 2.5]], [4.0, 1.0]]);
    let peak = [0.7, 0.8, 0.9]
        .map(|t| track_value_at(t, frames.clone()))
        .into_iter()
        .fold(f32::MIN, f32::max);
    assert!(peak > 4.0, "expected past 4, got {peak}");
}

#[test]
fn track_wrapped_bend_is_a_bend_per_lane() {
    let full = FULL_BEND_HALFWAY;
    let de = get_params_deserializers();
    let frames = json!([[0.0, null, [[0.0, 5.0]]], 4.0]);
    let parsed = de["$keyframes"](json!({ "keyframes": frames })).expect("a wrapped bend");
    assert_eq!(parsed.lane_count, 2);
    let v = track_with(0.5, 2, json!({ "keyframes": frames }));
    assert!(approx_eq(v[0], 2.0, 0.01), "lane 0: got {}", v[0]);
    assert!(approx_eq(v[1], full, 0.01), "lane 1: got {}", v[1]);
}

#[test]
fn track_every_curve_control_takes_a_signal() {
    // A cable carrying 5 V shapes each curve as the constant 5 would.
    let cable = json!({ "type": "cable", "module": "five", "port": "output", "lane": 0 });
    for (cabled, constant) in [
        (cable.clone(), json!(5.0)),
        (json!([cable, 0.0]), json!([5.0, 0.0])),
        (json!([0.0, 0.0, 5.0, cable]), json!([0.0, 0.0, 5.0, 5.0])),
    ] {
        let read = |curve: Value| {
            let graph = make_graph(vec![
                ("five", "$signal", json!({ "value": 5.0 })),
                (
                    "kf",
                    "$keyframes",
                    json!({ "playhead": 0.25, "keyframes": [[0.0, 0.0, curve], [4.0, 0.5], [4.0, 1.0]] }),
                ),
            ]);
            let patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
                .expect("from_graph failed");
            let kf = patch.sampleables.get("kf").unwrap();
            for _ in 0..10 {
                process_frame(&patch);
            }
            kf.get_value_at(DEFAULT_PORT, 0, 0)
        };
        let (got, want) = (read(cabled.clone()), read(constant));
        assert!(
            approx_eq(got, want, 1e-4) && !approx_eq(want, 2.0, 0.1),
            "{cabled}: expected {want}, got {got}"
        );
    }
}

#[test]
fn track_wrapped_array_is_a_value_per_lane() {
    let deserializers = get_params_deserializers();
    let de = deserializers.get("$keyframes").unwrap();
    let poly = de(json!({ "keyframes": [[[0.0, 3.0]], [[1.0, 2.0, 5.0], 1.0]] }))
        .expect("wrapped per-lane values");
    assert_eq!(poly.lane_count, 3);
}

#[test]
fn track_rejects_malformed_keyframes() {
    let deserializers = get_params_deserializers();
    let de = deserializers.get("$keyframes").unwrap();
    assert!(
        de(json!({ "keyframes": [[1.0, 0.8], [2.0, 0.2]] })).is_err(),
        "descending"
    );
    assert!(
        de(json!({ "keyframes": [[1.0, 0.8], 2.0, [3.0, 0.2]] })).is_err(),
        "descending around a spaced keyframe"
    );
    assert!(
        de(json!({ "keyframes": [[1.0, "wobble"]] })).is_err(),
        "a string position"
    );
    assert!(
        de(json!({ "keyframes": [[1.0, 0.0, 2.0, 4.0]] })).is_err(),
        "four elements"
    );
    assert!(de(json!({ "keyframes": [[]] })).is_err(), "empty tuple");
    assert!(
        de(json!({ "keyframes": [[1.0, 0.0, [1.0, 2.0, 3.0]]] })).is_err(),
        "three-element curve"
    );
    assert!(
        de(json!({ "keyframes": [[1.0, 0.0, [1.0, 2.0, 3.0, 4.0, 5.0]]] })).is_err(),
        "five-element curve"
    );
    assert!(
        de(json!({ "keyframes": [[1.0, 0.0, "cubicIn"]] })).is_err(),
        "a string curve"
    );
}

#[test]
fn track_publishes_playhead_output_and_keyframe_values() {
    let params = json!({
        "playhead": 0.0,
        "keyframes": [[[0.0, 2.0], null, [[1.0, 2.0], 3.0, 4.0, 5.0]], [[4.0, 6.0]]],
    });
    let m = make_module("$keyframes", "track-ui", params.clone());
    settle_and_read(m.as_ref(), 10);
    let builders = modular_core::dsp::get_module_state_builders();
    let (mut live, meta) = builders["$keyframes"](&params).expect("the editor shows by default");
    m.write_module_state(&mut *live);
    assert_eq!(
        meta.build_json(&*live),
        json!({ "keyframesLive": {
            "playhead": [0.0, 0.0],
            "value": [0.0, 2.0],
            "values": [[0.0, 4.0], [2.0, 6.0]],
            "curves": [
                [[1.0, 3.0, 4.0, 5.0], [0.0, 0.0, 0.0, 0.0]],
                [[2.0, 3.0, 4.0, 5.0], [0.0, 0.0, 0.0, 0.0]],
            ],
        } })
    );
}

#[test]
fn track_with_no_keyframes_outputs_zero() {
    let v = track_value_at(0.5, json!([]));
    assert!(approx_eq(v, 0.0, 0.001), "expected 0.0, got {v}");
}
