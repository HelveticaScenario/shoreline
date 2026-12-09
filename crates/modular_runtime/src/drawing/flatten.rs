//! Flattening an SVG's visible paths into polyline strokes.

use std::collections::HashMap;

use super::{Stroke, distance_f64, parallel_map};

/// Maximum/fallback line segments a curve is flattened into (and the fixed
/// step count used by [`flatten_cubic`]).
const CURVE_STEPS: usize = 32;

/// Flatness tolerance for adaptive curve flattening, as a fraction of the
/// drawing's overall extent (0.0002 × 10 V = 2 mV max chord error).
const CURVE_FLATNESS_FRAC: f32 = 2e-4;

/// Appends the cubic Bézier from `p0` through `c1` and `c2` to `p`, flattened
/// into line segments, to `stroke`; `p0` itself is not appended.
pub fn flatten_cubic(
    stroke: &mut Vec<[f32; 2]>,
    p0: [f32; 2],
    c1: [f32; 2],
    c2: [f32; 2],
    p: [f32; 2],
) {
    flatten_cubic_steps(stroke, p0, c1, c2, p, CURVE_STEPS);
}

#[inline]
fn flatten_cubic_steps(
    stroke: &mut Vec<[f32; 2]>,
    p0: [f32; 2],
    c1: [f32; 2],
    c2: [f32; 2],
    p: [f32; 2],
    steps: usize,
) {
    if steps <= 1 {
        stroke.push(p);
        return;
    }
    let inv = 1.0 / steps as f32;
    for i in 1..=steps {
        let t = i as f32 * inv;
        let u = 1.0 - t;
        let u2 = u * u;
        let t2 = t * t;
        let w0 = u2 * u;
        let w1 = 3.0 * u2 * t;
        let w2 = 3.0 * u * t2;
        let w3 = t2 * t;
        stroke.push([
            w0 * p0[0] + w1 * c1[0] + w2 * c2[0] + w3 * p[0],
            w0 * p0[1] + w1 * c1[1] + w2 * c2[1] + w3 * p[1],
        ]);
    }
}

/// Extracts and flattens every path in `tree`, returning `(own_frames, shared)`.
/// Path flattening runs in parallel across frames when there are many frames.
pub(super) fn extract_strokes(
    tree: &usvg::Tree,
    frame_ids: &[String],
) -> (Vec<Vec<Stroke>>, Vec<Stroke>) {
    let id_map: HashMap<&str, usize> = frame_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut shared_paths: Vec<&usvg::Path> = Vec::new();
    let mut own_paths: Vec<Vec<&usvg::Path>> = vec![Vec::new(); frame_ids.len()];
    collect_paths(
        tree.root(),
        &id_map,
        None,
        &mut shared_paths,
        &mut own_paths,
    );
    if own_paths.is_empty() {
        own_paths.push(Vec::new());
    }

    let curve_tol = estimate_curve_tolerance(&own_paths, &shared_paths);
    let shared = flatten_path_slice(&shared_paths, curve_tol);
    let own_frames = parallel_map(&own_paths, 4, |paths| flatten_path_slice(paths, curve_tol));
    (own_frames, shared)
}

/// Sorts every visible path reference under `group` into the frame whose
/// top-level group holds it, or into `shared` when no frame does.
fn collect_paths<'a>(
    group: &'a usvg::Group,
    id_map: &HashMap<&str, usize>,
    frame: Option<usize>,
    shared: &mut Vec<&'a usvg::Path>,
    own: &mut [Vec<&'a usvg::Path>],
) {
    for node in group.children() {
        match node {
            usvg::Node::Group(g) => {
                let frame = frame.or_else(|| id_map.get(g.id()).copied());
                collect_paths(g, id_map, frame, shared, own);
            }
            usvg::Node::Path(path) if path.is_visible() => match frame {
                Some(f) => own[f].push(path),
                None => shared.push(path),
            },
            usvg::Node::Path(_) | usvg::Node::Image(_) | usvg::Node::Text(_) => {}
        }
    }
}

/// Estimates the overall canvas extent from each path's precomputed control
/// bounds in O(paths), returning the flatness tolerance for adaptive curve
/// flattening (or `0.0` to fall back to fixed `CURVE_STEPS`).
fn estimate_curve_tolerance(own_paths: &[Vec<&usvg::Path>], shared_paths: &[&usvg::Path]) -> f32 {
    let (mut min_x, mut min_y) = (f32::INFINITY, f32::INFINITY);
    let (mut max_x, mut max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for path in own_paths.iter().flatten().chain(shared_paths.iter()) {
        let b = path.data().bounds();
        let t = path.abs_transform();
        let corners = [
            usvg::tiny_skia_path::Point::from_xy(b.left(), b.top()),
            usvg::tiny_skia_path::Point::from_xy(b.right(), b.top()),
            usvg::tiny_skia_path::Point::from_xy(b.left(), b.bottom()),
            usvg::tiny_skia_path::Point::from_xy(b.right(), b.bottom()),
        ];
        for mut c in corners {
            t.map_point(&mut c);
            min_x = min_x.min(c.x);
            min_y = min_y.min(c.y);
            max_x = max_x.max(c.x);
            max_y = max_y.max(c.y);
        }
    }
    let extent = (max_x - min_x).max(max_y - min_y);
    if extent.is_finite() && extent > 0.0 {
        extent * CURVE_FLATNESS_FRAC
    } else {
        0.0
    }
}

fn flatten_path_slice(paths: &[&usvg::Path], curve_tol: f32) -> Vec<Stroke> {
    let mut strokes = Vec::new();
    for path in paths {
        flatten_path(path, curve_tol, &mut strokes);
    }
    strokes
}

/// Wang's-formula step count for flattening a quadratic Bézier within `tol`.
#[inline]
fn quad_steps(p0: [f32; 2], c: [f32; 2], p: [f32; 2], tol: f32) -> usize {
    if tol <= 0.0 {
        return CURVE_STEPS;
    }
    let dx = p0[0] - 2.0 * c[0] + p[0];
    let dy = p0[1] - 2.0 * c[1] + p[1];
    let m = (dx * dx + dy * dy).sqrt();
    let n = (m / (4.0 * tol)).sqrt().ceil();
    if n.is_finite() {
        (n as usize).clamp(1, CURVE_STEPS)
    } else {
        CURVE_STEPS
    }
}

/// Wang's-formula step count for flattening a cubic Bézier within `tol`.
#[inline]
fn cubic_steps(p0: [f32; 2], c1: [f32; 2], c2: [f32; 2], p: [f32; 2], tol: f32) -> usize {
    if tol <= 0.0 {
        return CURVE_STEPS;
    }
    let d1x = p0[0] - 2.0 * c1[0] + c2[0];
    let d1y = p0[1] - 2.0 * c1[1] + c2[1];
    let d2x = c1[0] - 2.0 * c2[0] + p[0];
    let d2y = c1[1] - 2.0 * c2[1] + p[1];
    let m2 = (d1x * d1x + d1y * d1y).max(d2x * d2x + d2y * d2y);
    let m = m2.sqrt();
    let n = (0.75 * m / tol).sqrt().ceil();
    if n.is_finite() {
        (n as usize).clamp(1, CURVE_STEPS)
    } else {
        CURVE_STEPS
    }
}

fn push_valid_stroke(strokes: &mut Vec<Stroke>, stroke: Stroke) {
    if stroke.len() < 2 || !stroke.iter().all(|p| p[0].is_finite() && p[1].is_finite()) {
        return;
    }
    let len: f64 = stroke.windows(2).map(|w| distance_f64(&w[0], &w[1])).sum();
    if len.is_finite() && len > 1e-12 {
        strokes.push(stroke);
    }
}

fn flatten_path(path: &usvg::Path, curve_tol: f32, strokes: &mut Vec<Stroke>) {
    use usvg::tiny_skia_path::PathSegment;
    let transform = path.abs_transform();
    let map = |p: usvg::tiny_skia_path::Point| {
        let mut q = p;
        transform.map_point(&mut q);
        [q.x, q.y]
    };
    let mut current: Stroke = Vec::new();
    let mut start = [0.0f32; 2];
    for segment in path.data().segments() {
        match segment {
            PathSegment::MoveTo(p) => {
                push_valid_stroke(strokes, std::mem::take(&mut current));
                start = map(p);
                current.push(start);
            }
            PathSegment::LineTo(p) => current.push(map(p)),
            PathSegment::QuadTo(c, p) => {
                let p0 = *current.last().unwrap_or(&start);
                let (c, p) = (map(c), map(p));
                let steps = quad_steps(p0, c, p, curve_tol);
                if steps <= 1 {
                    current.push(p);
                } else {
                    let inv = 1.0 / steps as f32;
                    for i in 1..=steps {
                        let t = i as f32 * inv;
                        let u = 1.0 - t;
                        let w0 = u * u;
                        let w1 = 2.0 * u * t;
                        let w2 = t * t;
                        current.push([
                            w0 * p0[0] + w1 * c[0] + w2 * p[0],
                            w0 * p0[1] + w1 * c[1] + w2 * p[1],
                        ]);
                    }
                }
            }
            PathSegment::CubicTo(c1, c2, p) => {
                let p0 = *current.last().unwrap_or(&start);
                let (c1, c2, p) = (map(c1), map(c2), map(p));
                let steps = cubic_steps(p0, c1, c2, p, curve_tol);
                flatten_cubic_steps(&mut current, p0, c1, c2, p, steps);
            }
            PathSegment::Close => current.push(start),
        }
    }
    push_valid_stroke(strokes, current);
}

#[cfg(test)]
mod tests {
    use super::super::Drawing;
    use super::super::test_support::{ACROSS, close, cross_frames, svg};

    #[test]
    fn transforms_and_shapes_are_traced() {
        let d = Drawing::from_svg(
            "circle".into(),
            &svg(r#"<g transform="translate(50 50)"><circle r="40" stroke="black" fill="none"/></g>"#),
        )
        .unwrap();
        for i in 0..16 {
            let p = d.trace(i as f32 / 16.0, 0);
            assert!((p[0].hypot(p[1]) - 4.0).abs() < 0.02, "{p:?}");
        }
    }

    #[test]
    fn hidden_and_zero_length_paths_are_ignored() {
        let d = Drawing::from_svg(
            "vis".into(),
            &svg(
                r#"<rect x="0" y="0" width="100" height="100" fill="none" stroke="none"/>
                   <path d="M10 10 Z" stroke="black"/>
                   <path d="M0 50 H100" stroke="black"/>
                   <path d="M50 0 V100" stroke="black" visibility="hidden"/>"#,
            ),
        )
        .unwrap();
        assert!(close(d.trace(0.25, 0), ACROSS));
        assert!(close(d.trace(0.75, 0), [2.5, 0.0]));
    }

    #[test]
    fn shapes_outside_the_frames_are_drawn_in_each() {
        let d = cross_frames("", r#"<path d="M0 0 H100" stroke="black"/>"#);
        for frame in [0, 1] {
            // Each frame's own line, then the shared one, each half the phase.
            assert!(close(d.trace(0.75, frame), [0.0, 5.0]), "{frame}");
        }
    }

    #[test]
    fn a_hidden_group_is_a_frame_with_nothing_of_its_own() {
        let d = cross_frames(
            "",
            r#"<g style="display:none"><path d="M0 0 H100" stroke="black"/></g>"#,
        );
        assert!(close(d.trace(0.25, 2), [0.0, 0.0]));
        assert!(close(d.trace(0.25, 3), ACROSS));
    }

    #[test]
    fn an_empty_group_is_a_blank_frame() {
        let d = Drawing::from_svg(
            "blank".into(),
            &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g><g></g>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.25, 1), [0.0, 0.0]));
        assert!(close(d.trace(0.25, 2), ACROSS));
    }
}
