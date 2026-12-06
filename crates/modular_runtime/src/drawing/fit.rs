//! Fitting an SVG's coordinates into the ±5 V square.

use super::{DRAWING_HALF_SPAN, Stroke};

/// Maps a point of the SVG onto the ±5 V square every frame shares.
pub(super) struct Fit {
    center: [f32; 2],
    scale: f32,
    /// Width divided by height of the fitted box.
    pub(super) aspect: f32,
}

#[derive(Clone, Copy)]
pub(super) enum AlignAxis {
    Min,
    Mid,
    Max,
}

/// A root `preserveAspectRatio` rule.
#[derive(Clone, Copy)]
pub(super) enum AspectRule {
    None,
    Align {
        x: AlignAxis,
        y: AlignAxis,
        slice: bool,
    },
}

impl Default for AspectRule {
    fn default() -> Self {
        Self::Align {
            x: AlignAxis::Mid,
            y: AlignAxis::Mid,
            slice: false,
        }
    }
}

pub(super) fn parse_preserve_aspect_ratio(value: &str) -> AspectRule {
    let mut tokens = value.split_whitespace().peekable();
    if tokens.peek().copied() == Some("defer") {
        tokens.next();
    }
    let Some(align) = tokens.next() else {
        return AspectRule::default();
    };
    let slice = match (tokens.next(), tokens.next()) {
        (None | Some("meet"), None) => false,
        (Some("slice"), None) => true,
        _ => return AspectRule::default(),
    };
    if align == "none" {
        return AspectRule::None;
    }
    let parse_axis = |s: &str| match s {
        "Min" => Some(AlignAxis::Min),
        "Mid" => Some(AlignAxis::Mid),
        "Max" => Some(AlignAxis::Max),
        _ => None,
    };
    let (Some(x), Some(y)) = (
        align
            .strip_prefix('x')
            .and_then(|rest| rest.get(..3))
            .and_then(parse_axis),
        align
            .get(4..)
            .and_then(|rest| rest.strip_prefix('Y'))
            .and_then(parse_axis),
    ) else {
        return AspectRule::default();
    };
    AspectRule::Align { x, y, slice }
}

impl Fit {
    /// The fit centering `center` and scaling `extent` to the square, or
    /// `None` for an empty or unbounded extent. An unusable `raw_aspect` is 1.
    fn centered(center: [f32; 2], extent: f32, raw_aspect: f32) -> Option<Self> {
        let aspect = if raw_aspect.is_finite() && raw_aspect > 0.0 {
            raw_aspect
        } else {
            1.0
        };
        (extent.is_finite() && extent > 0.0).then(|| Self {
            center,
            scale: 2.0 * DRAWING_HALF_SPAN / extent,
            aspect,
        })
    }

    /// Fits the SVG's `viewBox` (`vb_w × vb_h`) as mapped by `usvg` into
    /// `[0, tree_w] × [0, tree_h]` under `aspect_rule` uniformly into ±5 V.
    pub(super) fn from_view_box(
        tree_w: f32,
        tree_h: f32,
        vb_w: f32,
        vb_h: f32,
        aspect_rule: AspectRule,
    ) -> Option<Self> {
        if !(tree_w.is_finite()
            && tree_h.is_finite()
            && tree_w > 0.0
            && tree_h > 0.0
            && vb_w.is_finite()
            && vb_h.is_finite()
            && vb_w > 0.0
            && vb_h > 0.0)
        {
            return None;
        }
        let align_center = |tree: f32, mapped: f32, axis: AlignAxis| match axis {
            AlignAxis::Min => mapped * 0.5,
            AlignAxis::Mid => tree * 0.5,
            AlignAxis::Max => tree - mapped * 0.5,
        };
        let (mapped_w, mapped_h, center, raw_aspect) = match aspect_rule {
            AspectRule::None => (
                tree_w,
                tree_h,
                [tree_w * 0.5, tree_h * 0.5],
                tree_w / tree_h,
            ),
            AspectRule::Align { x, y, slice } => {
                let s = if slice {
                    (tree_w / vb_w).max(tree_h / vb_h)
                } else {
                    (tree_w / vb_w).min(tree_h / vb_h)
                };
                let mw = vb_w * s;
                let mh = vb_h * s;
                (
                    mw,
                    mh,
                    [align_center(tree_w, mw, x), align_center(tree_h, mh, y)],
                    vb_w / vb_h,
                )
            }
        };
        Self::centered(center, mapped_w.max(mapped_h), raw_aspect)
    }

    /// The fit of every stroke of every frame and shared shapes, or `None` if
    /// they cover no area. Used when the SVG declares no `viewBox`.
    pub(super) fn of(own_frames: &[Vec<Stroke>], shared: &[Stroke]) -> Option<Self> {
        let (mut min, mut max) = ([f32::INFINITY; 2], [f32::NEG_INFINITY; 2]);
        for p in own_frames.iter().flatten().chain(shared.iter()).flatten() {
            min[0] = min[0].min(p[0]);
            min[1] = min[1].min(p[1]);
            max[0] = max[0].max(p[0]);
            max[1] = max[1].max(p[1]);
        }
        let w = max[0] - min[0];
        let h = max[1] - min[1];
        let raw_aspect = if w > 0.0 && h > 0.0 { w / h } else { 1.0 };
        Self::centered(
            [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5],
            w.max(h),
            raw_aspect,
        )
    }

    #[inline]
    pub(super) fn apply(&self, p: &[f32; 2]) -> [f32; 2] {
        [
            (p[0] - self.center[0]) * self.scale,
            (self.center[1] - p[1]) * self.scale,
        ]
    }
}

/// `p` moved onto the nearest point of the ±5 V square, so a table built from
/// a drawing that strays outside its `viewBox` holds the pen on the edge.
#[inline]
pub(super) fn clamp_to_square(p: [f32; 2]) -> [f32; 2] {
    [
        p[0].clamp(-DRAWING_HALF_SPAN, DRAWING_HALF_SPAN),
        p[1].clamp(-DRAWING_HALF_SPAN, DRAWING_HALF_SPAN),
    ]
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{close, svg};
    use super::super::{Drawing, DrawingTable};

    #[test]
    fn a_square_fits_viewbox_to_five_volts_with_y_up() {
        let d = Drawing::from_svg(
            "sq".into(),
            &svg(r#"<path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/>"#),
        )
        .unwrap();
        assert!((d.aspect() - 1.0).abs() < 1e-6);
        assert!(close(d.trace(0.0, 0), [-4.0, 4.0]));
        assert!(close(d.trace(0.25, 0), [4.0, 4.0]));
        assert!(close(d.trace(0.5, 0), [4.0, -4.0]));
        assert!(close(d.trace(0.75, 0), [-4.0, -4.0]));
        assert!(close(d.trace(1.0, 0), d.trace(0.0, 0)));
        assert!(close(d.trace(-0.75, 0), d.trace(0.25, 0)));
    }

    #[test]
    fn non_square_viewbox_preserves_aspect_even_with_percent_size() {
        let landscape = Drawing::from_svg(
            "wide".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="100%" height="100%">
                <path d="M0 0 H640 V360 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        let expected_aspect = 640.0 / 360.0;
        let half_y = 5.0 / expected_aspect;
        assert!((landscape.aspect() - expected_aspect).abs() < 1e-5);
        assert!(close(landscape.trace(0.0, 0), [-5.0, half_y]));
        // Perimeter = 2*(640+360) = 2000; top-right at 640/2000 = 0.32.
        assert!(close(landscape.trace(640.0 / 2000.0, 0), [5.0, half_y]));
        assert!(close(landscape.trace(0.5, 0), [5.0, -half_y]));

        let portrait = Drawing::from_svg(
            "tall".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 640">
                <path d="M0 0 H360 V640 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        let portrait_aspect = 360.0 / 640.0;
        let half_x = 5.0 * portrait_aspect;
        assert!((portrait.aspect() - portrait_aspect).abs() < 1e-5);
        assert!(close(portrait.trace(0.0, 0), [-half_x, 5.0]));
        assert!(close(portrait.trace(0.5, 0), [half_x, -5.0]));
    }

    #[test]
    fn without_viewbox_fits_to_stroke_bounds() {
        let d = Drawing::from_svg(
            "novb".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg">
                <path d="M10 20 H90 V60 H10 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        // Width 80, height 40 -> aspect 2.0, X in [-5, 5], Y in [-2.5, 2.5].
        assert!((d.aspect() - 2.0).abs() < 1e-5);
        assert!(close(d.trace(0.0, 0), [-5.0, 2.5]));
        assert!(close(d.trace(0.5, 0), [5.0, -2.5]));
    }

    #[test]
    fn every_frame_shares_one_fit() {
        let d = Drawing::from_svg(
            "fit".into(),
            &svg(r#"<g><path d="M40 50 H60" stroke="black"/></g>
                   <g><path d="M0 50 H100" stroke="black"/></g>"#),
        )
        .unwrap();
        assert!(close(d.trace(0.0, 0), [-1.0, 0.0]));
        assert!(close(d.trace(0.0, 1), [-5.0, 0.0]));
    }

    #[test]
    fn preserve_aspect_ratio_slice_and_alignment_fit_viewbox_cleanly() {
        let sliced = Drawing::from_svg(
            "slice".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="400" height="400" preserveAspectRatio="xMidYMid slice">
                <path d="M0 0 H640 V360 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        let half_y = 5.0 / (640.0 / 360.0);
        assert!(close(sliced.trace(0.0, 0), [-5.0, half_y]));
        assert!(close(sliced.trace(0.5, 0), [5.0, -half_y]));

        let min_aligned = Drawing::from_svg(
            "xmin".into(),
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="400" height="400" preserveAspectRatio="xMinYMin meet">
                <path d="M0 0 H640 V360 H0 Z" stroke="black" fill="none"/>
            </svg>"#,
        )
        .unwrap();
        assert!(close(min_aligned.trace(0.0, 0), [-5.0, half_y]));
        assert!(close(min_aligned.trace(0.5, 0), [5.0, -half_y]));
    }

    #[test]
    fn strokes_outside_the_viewbox_stay_within_five_volts() {
        let within = |p: [f32; 2]| p[0].abs() <= 5.0 && p[1].abs() <= 5.0;
        let still = DrawingTable::from_svg(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M-50 50 H150" stroke="black"/></svg>"#,
        )
        .unwrap();
        let moving =
            DrawingTable::from_svg(&svg(r#"<g><path d="M-50 50 H150" stroke="black"/></g>
               <g><path d="M50 -80 V180" stroke="black"/></g>"#))
            .unwrap();
        let mut reached_edge = false;
        for i in 0..4096 {
            let phase = i as f32 / 4096.0;
            let p = still.trace(phase, 0);
            assert!(within(p), "{p:?} at {phase}");
            reached_edge |= p[0] == 5.0;
            for frame_pos in [0.0, 0.3, 0.5, 1.0, 1.7] {
                let q = moving.trace_blended(phase, frame_pos);
                assert!(within(q), "{q:?} at {phase}, frame {frame_pos}");
            }
        }
        assert!(reached_edge);
    }
}
