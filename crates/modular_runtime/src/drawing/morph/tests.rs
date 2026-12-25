//! Blended playback across frames.

use super::super::test_support::{close, svg};
use super::super::{Drawing, distance};

#[test]
fn blended_trace_morphs_linearly_and_wraps_both_ways() {
    let d = Drawing::from_svg(
        "bars".into(),
        &svg(r#"<g><path d="M0 0 H100" stroke="black"/></g>
               <g><path d="M0 100 H100" stroke="black"/></g>"#),
    )
    .unwrap();
    assert!(close(d.trace_blended(0.5, 0.0), [0.0, 5.0]));
    assert!(close(d.trace_blended(0.5, 0.25), [0.0, 2.5]));
    assert!(close(d.trace_blended(0.5, 0.5), [0.0, 0.0]));
    assert!(close(d.trace_blended(0.5, 1.0), [0.0, -5.0]));
    // Wraps from last frame back to first in both directions.
    assert!(close(d.trace_blended(0.5, 1.5), [0.0, 0.0]));
    assert!(close(d.trace_blended(0.5, -0.25), [0.0, 2.5]));
    assert!(close(d.trace_blended(0.5, f64::NAN), [0.0, 5.0]));
}

#[test]
fn closed_loop_alignment_removes_start_offset_and_winding_twist() {
    // Same square: frame 0 starts top-left CW, frame 1 starts bottom-right CCW.
    let d = Drawing::from_svg(
        "twist".into(),
        &svg(
            r#"<g><path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/></g>
               <g><path d="M90 90 V10 H10 V90 Z" stroke="black" fill="none"/></g>"#,
        ),
    )
    .unwrap();
    for i in 0..64 {
        let p = d.trace_blended(i as f32 / 64.0, 0.5);
        let on_perimeter = p[0].abs().max(p[1].abs());
        assert!(
            (on_perimeter - 4.0).abs() < 0.05,
            "mid-morph point collapsed off square perimeter: {p:?}"
        );
    }
}

#[test]
fn open_stroke_alignment_reverses_opposite_direction() {
    let d = Drawing::from_svg(
        "rev".into(),
        &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g>
               <g><path d="M100 50 H0" stroke="black"/></g>"#),
    )
    .unwrap();
    assert!(close(d.trace_blended(0.0, 0.5), [-5.0, 0.0]));
    assert!(close(d.trace_blended(0.5, 0.5), [0.0, 0.0]));
    assert!(close(d.trace_blended(1.0 - 1e-4, 0.5), [5.0, 0.0]));
}

#[test]
fn multi_stroke_reordering_and_count_mismatch_align_lifts() {
    // Frame 0: one horizontal line.
    // Frame 1: vertical line first, then the matching horizontal line second.
    let d = Drawing::from_svg(
        "extra".into(),
        &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g>
               <g><path d="M50 0 V100" stroke="black"/><path d="M0 50 H100" stroke="black"/></g>"#),
    )
    .unwrap();
    // The horizontal line stays put, its share of the phase halfway between
    // all of frame 0 and half of frame 1.
    assert!(close(d.trace_blended(0.0, 0.5), [-5.0, 0.0]));
    assert!(close(d.trace_blended(0.375, 0.5), [0.0, 0.0]));
    // Vertical line grows from the intersection [0, 0] to half-height [-2.5, +2.5].
    let mut min_y = f32::INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    for i in 0..512 {
        let p = d.trace_blended(i as f32 / 512.0, 0.5);
        // Every blended point stays on one of the two axes — no smeared diagonal bridge.
        assert!(
            p[0].abs() < 0.05 || p[1].abs() < 0.05,
            "stray bridge point during multi-stroke morph: {p:?}"
        );
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
    }
    assert!((min_y - (-2.5)).abs() < 0.1, "min_y={min_y}");
    assert!((max_y - 2.5).abs() < 0.1, "max_y={max_y}");
}

#[test]
fn shared_shapes_stay_stationary_during_morph() {
    let d = Drawing::from_svg(
        "shared".into(),
        &svg(r#"<g><path d="M0 100 H20" stroke="black"/></g>
               <g><path d="M0 100 H100" stroke="black"/></g>
               <path d="M0 0 H100" stroke="black"/>"#),
    )
    .unwrap();
    // The shared line holds y = +5 and its full width at every morph position;
    // it takes the second half of the phase at least.
    for frame_pos in [0.0, 0.5, 1.0, 1.5] {
        let mut x_range = [f32::INFINITY, f32::NEG_INFINITY];
        for i in 0..=256 {
            let p = d.trace_blended(0.5 + i as f32 / 513.0, frame_pos);
            assert!((p[1] - 5.0).abs() < 0.01, "{p:?} at {frame_pos}");
            x_range = [x_range[0].min(p[0]), x_range[1].max(p[0])];
        }
        let end = d.trace_blended(1.0 - 1e-6, frame_pos);
        assert!(close(end, [5.0, 5.0]), "{end:?} at {frame_pos}");
        assert!(x_range[0] < 0.0 && x_range[1] > 4.9, "{x_range:?}");
    }
}

#[test]
fn blank_frame_morphs_smoothly_from_center() {
    let d = Drawing::from_svg(
        "from-blank".into(),
        &svg(r#"<g></g><g><path d="M0 50 H100" stroke="black"/></g>"#),
    )
    .unwrap();
    assert!(close(d.trace_blended(0.0, 0.0), [0.0, 0.0]));
    assert!(close(d.trace_blended(0.0, 0.5), [-2.5, 0.0]));
    assert!(close(d.trace_blended(1.0 - 1e-4, 0.5), [2.5, 0.0]));
    assert!(close(d.trace_blended(0.0, 1.0), [-5.0, 0.0]));
}

#[test]
fn multi_frame_closed_loops_stay_continuous_across_all_boundaries() {
    let shapes = include_str!("../../../../../assets/builtin/drawings/shapes.svg");
    let d = Drawing::from_svg("shapes.svg".into(), shapes).unwrap();
    for boundary in [1.0, 2.0, 3.0, 4.0] {
        for i in 0..32 {
            let phase = i as f32 / 32.0;
            let before = d.trace_blended(phase, boundary - 1e-4);
            let after = d.trace_blended(phase, boundary + 1e-4);
            assert!(
                distance(&before, &after) < 0.02,
                "discontinuity at boundary {boundary} phase {phase}: {before:?} -> {after:?}"
            );
        }
    }
}

#[test]
fn spatial_greedy_matching_aligns_over_hungarian_threshold() {
    // 140 strokes per frame exceeds MAX_HUNGARIAN_STROKES (128), exercising
    // the spatial-grid greedy matcher and AABB-pruned unmatched anchors.
    use std::fmt::Write;
    let mut frame0 = String::new();
    let mut frame1 = String::new();
    let mut frame1_strokes = Vec::new();
    for i in 0..140 {
        let x = (i % 14) as f32 * 10.0;
        let y = (i / 14) as f32 * 10.0;
        let _ = write!(frame0, r#"<path d="M{x} {y} h6" stroke="black"/>"#);
        frame1_strokes.push(format!(
            r#"<path d="M{} {} h6" stroke="black"/>"#,
            x + 0.5,
            y + 0.5
        ));
    }
    // Reverse stroke order on frame 1 so the spatial matcher must actually
    // pair each stroke with its shifted neighbor, plus 4 extra strokes.
    for s in frame1_strokes.into_iter().rev() {
        frame1.push_str(&s);
    }
    for k in 0..4 {
        let y = 150.0 + k as f32 * 5.0;
        let _ = write!(frame1, r#"<path d="M0 {y} h6" stroke="black"/>"#);
    }
    let d = Drawing::from_svg(
        "many".into(),
        &format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g>{frame0}</g><g>{frame1}</g></svg>"#
        ),
    )
    .unwrap();
    // Every matched stroke only shifts by (0.5, 0.5) in 200×200 (0.025 V),
    // so mid-morph points on the first stroke stay right near its start.
    let p0 = d.trace_blended(0.0, 0.0);
    let p_mid = d.trace_blended(0.0, 0.5);
    assert!(
        distance(&p0, &p_mid) < 0.1,
        "border stroke mismatched across frames: {p0:?} -> {p_mid:?}"
    );
    for i in 0..64 {
        let p = d.trace_blended(i as f32 / 64.0, 0.5);
        assert!(p[0].is_finite() && p[1].is_finite(), "{p:?}");
        assert!(p[0].abs() <= 5.01 && p[1].abs() <= 5.01, "{p:?}");
    }
}

/// The pen position at every phase as frame `boundary` is reached from the
/// morph before it and left by the morph after it.
fn boundary_jump(d: &Drawing, boundary: f64) -> f32 {
    (0..397)
        .map(|i| {
            let phase = (i as f32 + 0.37) / 397.0;
            let before = d.trace_blended(phase, boundary - 1e-7);
            let after = d.trace_blended(phase, boundary);
            distance(&before, &after)
        })
        .fold(0.0, f32::max)
}

#[test]
fn blended_playback_runs_on_through_every_frame() {
    // Strokes of differing lengths, some with no partner in the next frame.
    let d = Drawing::from_svg(
        "grow".into(),
        &svg(
            r#"<g><path d="M40 40 H60 V60 H40 Z" stroke="black" fill="none"/></g>
               <g><path d="M30 30 H70 V70 H30 Z" stroke="black" fill="none"/>
                  <path d="M5 90 H95" stroke="black"/></g>
               <g><path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/></g>
               <g><path d="M50 5 V95" stroke="black"/><path d="M5 50 H45" stroke="black"/>
                  <path d="M80 20 H90 V30 H80 Z" stroke="black" fill="none"/></g>"#,
        ),
    )
    .unwrap();
    // Frame 4 is frame 0 again, reached by the morph from the last frame.
    for boundary in [0.0, 1.0, 2.0, 3.0, 4.0, -1.0] {
        let jump = boundary_jump(&d, boundary);
        assert!(jump < 1e-3, "jump of {jump} V at frame {boundary}");
    }
}

#[test]
fn every_builtin_drawing_blends_without_jumps() {
    let shapes = include_str!("../../../../../assets/builtin/drawings/shapes.svg");
    let d = Drawing::from_svg("shapes.svg".into(), shapes).unwrap();
    for boundary in [0.0, 1.0, 2.0, 3.0, 4.0] {
        let jump = boundary_jump(&d, boundary);
        assert!(jump < 1e-3, "jump of {jump} V at frame {boundary}");
    }
}
