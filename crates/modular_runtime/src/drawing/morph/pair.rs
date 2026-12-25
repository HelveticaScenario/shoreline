//! The morph from one frame to the next, traced straight from both frames'
//! own tables.

use super::super::DRAWING_TABLE_LEN;
use super::super::fit::clamp_to_square;
use super::canon::{CanonFrame, Span};
use super::plan::{Segment, Side};

/// A morph between two frames: a run of segments, each one stroke of the
/// `from` frame becoming one of the `to` frame (or a dot). A segment covers
/// the phases its `from` stroke takes in the `from` frame's table at the start
/// of the morph, and those its `to` stroke takes in the `to` frame's table at
/// the end, so the morph begins and ends exactly on those tables.
#[derive(Debug)]
pub(super) struct MorphPair {
    /// Each segment's start phase as `[from, to]`, then `[1, 1]`.
    bounds: Box<[[f32; 2]]>,
    from: Box<[Span]>,
    to: Box<[Span]>,
}

impl MorphPair {
    pub(super) fn new(segments: &[Segment], from: &CanonFrame, to: &CanonFrame) -> Self {
        let span = |frame: &CanonFrame, side: Side| match side {
            Side::Own(pos) => frame.own[pos],
            Side::Shared(idx) => frame.shared[idx],
            Side::Anchor(p) => Span::Point(clamp_to_square(p)),
        };
        let from_spans: Box<[Span]> = segments.iter().map(|s| span(from, s.from)).collect();
        let to_spans: Box<[Span]> = segments.iter().map(|s| span(to, s.to)).collect();
        let from_starts = starts(&from_spans);
        let to_starts = starts(&to_spans);
        // A frame with nothing drawn is a dot everywhere, so it takes the
        // other frame's timing.
        let (from_starts, to_starts) = match (from_starts, to_starts) {
            (Some(f), Some(t)) => (f, t),
            (Some(f), None) => (f.clone(), f),
            (None, Some(t)) => (t.clone(), t),
            (None, None) => (Vec::new(), Vec::new()),
        };
        let bounds = from_starts
            .into_iter()
            .zip(to_starts)
            .map(|(f, t)| [f, t])
            .collect();
        Self {
            bounds,
            from: from_spans,
            to: to_spans,
        }
    }

    /// The pen position at `phase` (wrapping into 0–1), `frac` (0–1) of the
    /// way from `from`'s table to `to`'s.
    #[inline]
    pub(super) fn trace(
        &self,
        phase: f32,
        frac: f32,
        from: &[[f32; 2]],
        to: &[[f32; 2]],
    ) -> [f32; 2] {
        let segments = self.bounds.len().saturating_sub(1);
        if segments == 0 {
            return [0.0, 0.0];
        }
        let wrapped = phase - phase.floor();
        let x = if wrapped.is_finite() && wrapped < 1.0 {
            wrapped
        } else {
            0.0
        };
        // Weighting both ends keeps each end exact at `frac` 0 and 1.
        let keep = 1.0 - frac;
        let at = |j: usize| {
            let [f, t] = self.bounds[j];
            f * keep + t * frac
        };
        let (mut lo, mut hi) = (0, segments);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if at(mid) <= x {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let (start, end) = (at(lo), at(lo + 1));
        let u = if end > start {
            ((x - start) / (end - start)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let a = self.from[lo].sample(from, u);
        let b = self.to[lo].sample(to, u);
        [a[0] * keep + b[0] * frac, a[1] * keep + b[1] * frac]
    }
}

/// Each span's start phase, then 1, or `None` when the spans take no slots.
fn starts(spans: &[Span]) -> Option<Vec<f32>> {
    let mut out = Vec::with_capacity(spans.len() + 1);
    let mut slot = 0usize;
    for s in spans {
        out.push(slot as f32 / DRAWING_TABLE_LEN as f32);
        slot += s.width();
    }
    (slot > 0).then(|| {
        out.push(1.0);
        out
    })
}
