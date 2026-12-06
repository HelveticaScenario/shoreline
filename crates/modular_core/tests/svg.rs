//! `$svg` frame switching and blending.

use std::collections::HashMap;
use std::sync::Arc;

use modular_core::drawing::DrawingTable;
use serde_json::json;

mod common;
use common::*;

/// Each pass of an `$svg` animation (between phase wraps) as the kinds of
/// sample it drew: `'a'` on the horizontal frame, `'u'` on the vertical one.
fn svg_passes(switch: &str) -> Vec<String> {
    let cable =
        |module: &str| json!({ "type": "cable", "module": module, "port": "output", "lane": 0 });
    let graph = make_graph(vec![
        ("phase", "$ramp", json!({ "freq": 0.0 })),
        ("clock", "$ramp", json!({ "freq": -6.0 })),
        (
            "pen",
            "$svg",
            json!({
                "file": { "type": "drawing_ref", "path": "frames.svg" },
                "phase": cable("phase"),
                "frame": cable("clock"),
                "switch": switch,
            }),
        ),
    ]);
    let mut patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");
    let frames = DrawingTable::from_svg(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-fps="8">
            <g><path d="M0 50 H100" stroke="black"/></g>
            <g><path d="M50 0 V100" stroke="black"/></g></svg>"#,
    )
    .unwrap();
    patch
        .drawing_data
        .insert("frames.svg".into(), Arc::new(frames));
    patch.connect_all();
    let phase = patch.sampleables.get("phase").unwrap();
    let pen = patch.sampleables.get("pen").unwrap();
    let mut passes = vec![String::new()];
    let mut last = 0.0;
    for _ in 0..48_000 {
        process_frame(&patch);
        let p = phase.get_value_at(DEFAULT_PORT, 0, 0);
        if p < last {
            passes.push(String::new());
        }
        last = p;
        let (x, y) = (
            pen.get_value_at(DEFAULT_PORT, 0, 0),
            pen.get_value_at(DEFAULT_PORT, 1, 0),
        );
        let pass = passes.last_mut().unwrap();
        if y.abs() < 1e-4 && x.abs() > 0.1 && !pass.contains('a') {
            pass.push('a');
        } else if x.abs() < 1e-4 && y.abs() > 0.1 && !pass.contains('u') {
            pass.push('u');
        }
    }
    passes
}

#[test]
fn svg_switch_wrap_draws_each_pass_on_one_frame() {
    let passes = svg_passes("wrap");
    assert!(passes.iter().all(|p| p.len() <= 1), "{passes:?}");
    assert!(passes.iter().any(|p| p == "a") && passes.iter().any(|p| p == "u"));
}

#[test]
fn svg_switch_now_cuts_mid_pass() {
    assert!(svg_passes("now").iter().any(|p| p.len() == 2));
}

/// Renders a two-frame horizontal-bar `$svg` (`y = +5` and `y = -5`) with
/// `blend: true` and returns each pass's `y` samples.
fn svg_blended_y_passes(switch: &str) -> Vec<Vec<f32>> {
    let cable =
        |module: &str| json!({ "type": "cable", "module": module, "port": "output", "lane": 0 });
    let graph = make_graph(vec![
        ("phase", "$ramp", json!({ "freq": -2.0 })),
        ("clock", "$ramp", json!({ "freq": -7.0 })),
        (
            "pen",
            "$svg",
            json!({
                "file": { "type": "drawing_ref", "path": "bars.svg" },
                "phase": cable("phase"),
                "frame": cable("clock"),
                "switch": switch,
                "blend": true,
            }),
        ),
    ]);
    let mut patch = from_graph(&graph, SAMPLE_RATE, TEST_BLOCK_SIZE, &HashMap::new())
        .expect("from_graph failed");
    let bars = DrawingTable::from_svg(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-fps="2">
            <g><path d="M0 0 H100" stroke="black"/></g>
            <g><path d="M0 100 H100" stroke="black"/></g></svg>"#,
    )
    .unwrap();
    patch.drawing_data.insert("bars.svg".into(), Arc::new(bars));
    patch.connect_all();
    let phase = patch.sampleables.get("phase").unwrap();
    let pen = patch.sampleables.get("pen").unwrap();
    let mut passes = vec![Vec::new()];
    let mut last = 0.0;
    for _ in 0..24_000 {
        process_frame(&patch);
        let p = phase.get_value_at(DEFAULT_PORT, 0, 0);
        if p < last {
            passes.push(Vec::new());
        }
        last = p;
        passes
            .last_mut()
            .unwrap()
            .push(pen.get_value_at(DEFAULT_PORT, 1, 0));
    }
    passes
}

#[test]
fn svg_blend_wrap_holds_intermediate_frame_per_pass() {
    let passes = svg_blended_y_passes("wrap");
    let mut saw_intermediate = false;
    for pass in &passes {
        if pass.is_empty() {
            continue;
        }
        let first = pass[0];
        let spread = pass
            .iter()
            .map(|&y| (y - first).abs())
            .fold(0.0f32, f32::max);
        assert!(spread < 1e-4, "wrap pass drifted mid-pass by {spread}");
        if first.abs() < 4.0 {
            saw_intermediate = true;
        }
    }
    assert!(saw_intermediate, "expected blended intermediate passes");
}

#[test]
fn svg_blend_now_morphs_continuously_mid_pass() {
    let passes = svg_blended_y_passes("now");
    let mut saw_smooth_drift = false;
    for pass in &passes {
        if pass.len() < 10 {
            continue;
        }
        let span = pass.iter().copied().fold(f32::NEG_INFINITY, f32::max)
            - pass.iter().copied().fold(f32::INFINITY, f32::min);
        let max_step = pass
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0f32, f32::max);
        assert!(max_step < 0.05, "unexpected jump {max_step} during blend");
        if span > 0.1 {
            saw_smooth_drift = true;
        }
    }
    assert!(saw_smooth_drift, "expected continuous mid-pass morphing");
}
