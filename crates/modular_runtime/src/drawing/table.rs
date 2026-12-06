//! The traced tables of a drawing's frames, and playback along them.

use std::result::Result as StdResult;

use super::fit::{Fit, clamp_to_square};
use super::flatten::extract_strokes;
use super::morph::Morphs;
use super::parse::parse_svg_tree;
use super::{CLOSED_EPS, DRAWING_TABLE_LEN, Stroke, distance, distance_f64, parallel_map};

/// Maps `phase` (wrapping into `0..1`) to a `(table_index, frac)` pair for
/// linear interpolation across a `DRAWING_TABLE_LEN` table.
#[inline]
fn table_pos(phase: f32) -> (usize, f32) {
    let wrapped = phase - phase.floor();
    let pos = if wrapped.is_finite() {
        wrapped * DRAWING_TABLE_LEN as f32
    } else {
        0.0
    };
    let i = (pos as usize).min(DRAWING_TABLE_LEN - 1);
    (i, pos - i as f32)
}

/// One frame's pen positions, evenly spaced along its length and fitted to
/// ±5 V with every other frame of its drawing, with y pointing up.
#[derive(Debug)]
struct Frame {
    points: Box<[[f32; 2]]>,
    /// Whether the pen lifts between point `i` and the next one (wrapping),
    /// where the frame jumps between strokes instead of drawing a line.
    lifts: Box<[bool]>,
}

impl Frame {
    /// A frame with nothing drawn, holding the pen at the center.
    fn blank() -> Self {
        Self {
            points: vec![[0.0; 2]; DRAWING_TABLE_LEN].into_boxed_slice(),
            lifts: vec![false; DRAWING_TABLE_LEN].into_boxed_slice(),
        }
    }

    fn from_strokes(own: &[Stroke], shared: &[Stroke], fit: &Fit) -> Self {
        let total_strokes = own.len() + shared.len();
        if total_strokes == 0 {
            return Self::blank();
        }
        let stroke_at = |idx: usize| -> &Stroke {
            if idx < own.len() {
                &own[idx]
            } else {
                &shared[idx - own.len()]
            }
        };

        // Total drawn length across all strokes; jumps between strokes take no
        // length, so the pen spends no time on them.
        let mut total = 0.0f64;
        for s in own.iter().chain(shared.iter()) {
            for w in s.windows(2) {
                total += distance_f64(&w[0], &w[1]);
            }
        }
        if !total.is_finite() || total <= 0.0 {
            return Self::blank();
        }

        let mut points = Vec::with_capacity(DRAWING_TABLE_LEN);
        let mut lifts = vec![false; DRAWING_TABLE_LEN];
        let mut stroke = 0usize;
        let mut seg = 0usize;
        let mut seg_start = 0.0f64;
        let s0 = stroke_at(0);
        let mut seg_len = distance_f64(&s0[0], &s0[1]);
        let mut seg_a = fit.apply(&s0[0]);
        let mut seg_b = fit.apply(&s0[1]);
        let mut prev_stroke = 0usize;
        let inv_table = total / DRAWING_TABLE_LEN as f64;

        for k in 0..DRAWING_TABLE_LEN {
            let target = inv_table * k as f64;
            loop {
                let s = stroke_at(stroke);
                if target <= seg_start + seg_len
                    || (stroke + 1 == total_strokes && seg + 2 == s.len())
                {
                    let t = if seg_len > 0.0 {
                        ((target - seg_start) / seg_len).clamp(0.0, 1.0) as f32
                    } else {
                        0.0
                    };
                    points.push(clamp_to_square([
                        seg_a[0] + (seg_b[0] - seg_a[0]) * t,
                        seg_a[1] + (seg_b[1] - seg_a[1]) * t,
                    ]));
                    if k > 0 && stroke != prev_stroke {
                        lifts[k - 1] = true;
                    }
                    prev_stroke = stroke;
                    break;
                }
                seg_start += seg_len;
                seg += 1;
                if seg + 1 == s.len() {
                    seg = 0;
                    stroke += 1;
                }
                let ns = stroke_at(stroke);
                seg_len = distance_f64(&ns[seg], &ns[seg + 1]);
                seg_a = fit.apply(&ns[seg]);
                seg_b = fit.apply(&ns[seg + 1]);
            }
        }

        let first = fit.apply(&stroke_at(0)[0]);
        let last = fit.apply(
            stroke_at(total_strokes - 1)
                .last()
                .expect("strokes hold 2+ points"),
        );
        let closed = distance(&first, &last) <= CLOSED_EPS;
        lifts[DRAWING_TABLE_LEN - 1] = !closed;
        Self {
            points: points.into_boxed_slice(),
            lifts: lifts.into_boxed_slice(),
        }
    }
}

/// A drawing's frames, each traced as its own table, the morphs between
/// neighbouring frames, aspect ratio, and the rate they play at.
#[derive(Debug)]
pub struct DrawingTable {
    frames: Box<[Frame]>,
    morphs: Option<Morphs>,
    fps: f32,
    aspect: f32,
}

impl DrawingTable {
    /// Parses `svg` and traces every visible shape in document order, each
    /// stroke followed by the next with the pen lifted between them. With two
    /// or more top-level groups, each one is a frame, and shapes outside them
    /// are drawn in every frame.
    pub fn from_svg(svg: &str) -> StdResult<Self, String> {
        Self::from_svg_with_morphs(svg, true)
    }

    /// Like [`Self::from_svg`], but skips building morphs when `build_morphs`
    /// is `false` (for drawings played without `blend: true`).
    pub fn from_svg_with_morphs(svg: &str, build_morphs: bool) -> StdResult<Self, String> {
        let parsed = parse_svg_tree(svg)?;
        let (own_frames, shared) = extract_strokes(&parsed.tree, &parsed.frame_ids);
        let has_strokes = !shared.is_empty() || own_frames.iter().any(|f| !f.is_empty());
        let fit = if let Some([vb_w, vb_h]) = parsed.view_box {
            let size = parsed.tree.size();
            Fit::from_view_box(size.width(), size.height(), vb_w, vb_h, parsed.aspect_rule)
                .or_else(|| Fit::of(&own_frames, &shared))
        } else {
            Fit::of(&own_frames, &shared)
        };
        let aspect = fit.as_ref().map_or(1.0, |f| f.aspect);
        let (frames, morphs) = match fit {
            Some(fit) if has_strokes => {
                let frames =
                    parallel_map(&own_frames, 4, |f| Frame::from_strokes(f, &shared, &fit))
                        .into_boxed_slice();
                let morphs = if build_morphs {
                    Morphs::build(&own_frames, &shared, &fit)
                } else {
                    None
                };
                (frames, morphs)
            }
            _ => (Box::default(), None),
        };
        Ok(Self {
            frames,
            morphs,
            fps: parsed.fps,
            aspect,
        })
    }

    /// Whether this table is ready for blended playback (`trace_blended`).
    pub fn has_morphs(&self) -> bool {
        self.frames.len() < 2 || self.morphs.is_some()
    }

    /// Width divided by height of the drawing's fitted bounds (`viewBox` when
    /// present, otherwise the union of all strokes' bounds).
    pub fn aspect(&self) -> f32 {
        self.aspect
    }

    /// The number of frames traced.
    pub(super) fn frame_count(&self) -> usize {
        self.frames.len()
    }

    /// Continuous frame position `seconds` into the drawing, before wrapping.
    pub(super) fn frame_pos(&self, seconds: f32) -> f64 {
        let pos = f64::from(seconds) * f64::from(self.fps);
        if pos.is_finite() { pos } else { 0.0 }
    }

    /// The pen position at `phase`, which wraps into 0–1, on frame `frame`,
    /// which wraps both ways around the drawing's frames.
    #[inline]
    pub fn trace(&self, phase: f32, frame: i64) -> [f32; 2] {
        let count = self.frames.len();
        if count == 0 {
            return [0.0, 0.0];
        }
        let f = &self.frames[frame.rem_euclid(count as i64) as usize];
        let (i, t) = table_pos(phase);
        let a = f.points[i];
        if f.lifts[i] {
            return a;
        }
        let b = f.points[(i + 1) % DRAWING_TABLE_LEN];
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    /// The pen position at `phase`, blending smoothly across adjacent frames at
    /// continuous position `frame_pos` (wrapping both ways). Falls back to
    /// stepped frames when built without morphs.
    #[inline]
    pub(super) fn trace_blended(&self, phase: f32, frame_pos: f64) -> [f32; 2] {
        match &self.morphs {
            Some(morphs) => morphs.trace(phase, frame_pos),
            None => {
                let frame = if frame_pos.is_finite() {
                    frame_pos.floor() as i64
                } else {
                    0
                };
                self.trace(phase, frame)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{ACROSS, UP, close, svg};
    use super::super::{DRAWING_TABLE_LEN, Drawing};
    use super::DrawingTable;

    #[test]
    fn the_pen_jumps_between_strokes_without_drawing() {
        let d = Drawing::from_svg(
            "two".into(),
            &svg(r#"<path d="M0 0 H100 M0 100 H100" stroke="black"/>"#),
        )
        .unwrap();
        // Each stroke takes half the phase, and the jump between them none.
        assert!(close(d.trace(0.25, 0), [0.0, 5.0]));
        assert!(close(d.trace(0.75, 0), [0.0, -5.0]));
        let just_before = d.trace(0.5 - 0.5 / DRAWING_TABLE_LEN as f32, 0);
        assert!(just_before[1] > 4.99, "{just_before:?}");
        // Phase wraps from the end of the second stroke to the start of the first.
        let end = d.trace(1.0 - 0.1 / DRAWING_TABLE_LEN as f32, 0);
        assert!(end[1] < -4.99, "{end:?}");
    }

    #[test]
    fn an_empty_drawing_holds_the_center() {
        let d = Drawing::from_svg("empty".into(), &svg("")).unwrap();
        assert_eq!(d.trace(0.3, 0), [0.0, 0.0]);
    }

    #[test]
    fn single_frame_drawing_blends_without_error() {
        let d = Drawing::from_svg(
            "one".into(),
            &svg(r#"<path d="M10 10 H90 V90 H10 Z" stroke="black" fill="none"/>"#),
        )
        .unwrap();
        assert!(close(d.trace_blended(0.25, 1.3), d.trace(0.25, 0)));
    }

    #[test]
    fn frames_only_table_skips_morphs_and_traces_identically() {
        let shapes = include_str!("../../../../assets/builtin/drawings/shapes.svg");
        let full = DrawingTable::from_svg(shapes).unwrap();
        let frames_only = DrawingTable::from_svg_with_morphs(shapes, false).unwrap();
        assert!(full.has_morphs());
        assert!(!frames_only.has_morphs());
        for frame in 0..4 {
            for i in 0..32 {
                let phase = i as f32 / 32.0;
                assert_eq!(full.trace(phase, frame), frames_only.trace(phase, frame));
            }
        }
    }

    #[test]
    fn frames_only_table_steps_frames_when_trace_blended_is_called() {
        let table = DrawingTable::from_svg_with_morphs(
            &svg(r#"<g><path d="M0 50 H100" stroke="black"/></g>
                   <g><path d="M50 100 V0" stroke="black"/></g>"#),
            false,
        )
        .unwrap();
        assert!(close(table.trace_blended(0.25, 0.4), ACROSS));
        assert!(close(table.trace_blended(0.25, 1.4), UP));
    }
}
