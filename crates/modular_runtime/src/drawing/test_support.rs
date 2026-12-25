//! Shared helpers for the drawing tests.

use super::{Drawing, distance};

/// `body` inside a 100 × 100 `viewBox`.
pub(super) fn svg(body: &str) -> String {
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">{body}</svg>"#)
}

pub(super) fn close(a: [f32; 2], b: [f32; 2]) -> bool {
    distance(&a, &b) < 0.01
}

/// Two frames, a horizontal line through the middle and a vertical one.
pub(super) fn cross_frames(root: &str, extra: &str) -> Drawing {
    Drawing::from_svg(
        "frames".into(),
        &format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" {root}>
               <g><path d="M0 50 H100" stroke="black"/></g>
               <g id="up"><path d="M50 100 V0" stroke="black"/></g>{extra}</svg>"#
        ),
    )
    .unwrap()
}

/// A quarter of the way along `cross_frames`' first frame.
pub(super) const ACROSS: [f32; 2] = [-2.5, 0.0];
/// A quarter of the way along `cross_frames`' second frame.
pub(super) const UP: [f32; 2] = [0.0, -2.5];
