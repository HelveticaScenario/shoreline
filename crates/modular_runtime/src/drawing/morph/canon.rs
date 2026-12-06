//! Each frame's own table for morphing: its strokes in their planned order
//! and alignment, every stroke's slots running it from end to end.

use super::super::DRAWING_TABLE_LEN;
use super::super::fit::clamp_to_square;
use super::plan::OrientedStroke;
use super::stroke::{Alignment, FittedStroke, StrokeCursor};

/// Where a stroke lies in its frame's table: a run of slots, or a single
/// point that takes no time to draw.
#[derive(Clone, Copy, Debug)]
pub(super) enum Span {
    Slots { start: usize, count: usize },
    Point([f32; 2]),
}

impl Span {
    /// Slots of the table this span takes.
    #[inline]
    pub(super) fn width(self) -> usize {
        match self {
            Self::Slots { count, .. } => count,
            Self::Point(_) => 0,
        }
    }

    /// The point `u` (`0..=1`) of the way along this span of `points`.
    #[inline]
    pub(super) fn sample(self, points: &[[f32; 2]], u: f32) -> [f32; 2] {
        match self {
            Self::Point(p) => p,
            Self::Slots { start, count } => {
                let last = count - 1;
                let pos = u * last as f32;
                let i = (pos as usize).min(last);
                let a = points[start + i];
                if i == last {
                    return a;
                }
                let b = points[start + i + 1];
                let t = pos - i as f32;
                [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
            }
        }
    }
}

/// One frame laid out for morphing: `DRAWING_TABLE_LEN` points (none for a
/// frame with nothing drawn), with every stroke's span in them.
#[derive(Debug)]
pub(super) struct CanonFrame {
    pub(super) points: Box<[[f32; 2]]>,
    /// The frame's own strokes, in its planned order.
    pub(super) own: Vec<Span>,
    /// The shapes outside the frames.
    pub(super) shared: Vec<Span>,
}

impl CanonFrame {
    /// Lays out `order`'s strokes of `raw`, then `shared`, each taking slots in
    /// proportion to its length, from its first point to its last.
    pub(super) fn new(
        order: &[OrientedStroke],
        raw: &[FittedStroke],
        shared: &[FittedStroke],
    ) -> Self {
        let strokes: Vec<(&FittedStroke, Alignment)> = order
            .iter()
            .map(|s| (&raw[s.idx], s.align))
            .chain(shared.iter().map(|s| (s, Alignment::IDENTITY)))
            .collect();
        let weights: Vec<f64> = strokes.iter().map(|(s, _)| s.length()).collect();
        let total_weight: f64 = weights.iter().sum();
        let counts = if total_weight.is_finite() && total_weight > 0.0 {
            allocate_slots(&weights, total_weight)
        } else {
            vec![0; weights.len()]
        };

        let mut points = Vec::with_capacity(DRAWING_TABLE_LEN);
        let mut spans = Vec::with_capacity(strokes.len());
        for (&(stroke, align), count) in strokes.iter().zip(counts) {
            let mut cursor = StrokeCursor::new(stroke, align);
            if count == 0 {
                spans.push(Span::Point(clamp_to_square(cursor.sample(0.0))));
                continue;
            }
            spans.push(Span::Slots {
                start: points.len(),
                count,
            });
            let inv = if count > 1 {
                1.0 / (count - 1) as f64
            } else {
                0.0
            };
            points.extend((0..count).map(|i| clamp_to_square(cursor.sample(i as f64 * inv))));
        }
        let shared_spans = spans.split_off(order.len());
        Self {
            points: points.into_boxed_slice(),
            own: spans,
            shared: shared_spans,
        }
    }
}

/// Distributes `DRAWING_TABLE_LEN` slots proportionally to `weights`, giving
/// every positive-weight stroke at least one slot whenever enough slots exist.
fn allocate_slots(weights: &[f64], total_weight: f64) -> Vec<usize> {
    let positive = weights.iter().filter(|&&w| w > 0.0).count();
    let mut counts = vec![0usize; weights.len()];

    if positive <= DRAWING_TABLE_LEN {
        let remaining = DRAWING_TABLE_LEN - positive;
        let mut fracs = Vec::with_capacity(positive);
        let mut used = 0usize;
        for (i, &w) in weights.iter().enumerate() {
            if w > 0.0 {
                let exact = remaining as f64 * (w / total_weight);
                let extra = exact.floor() as usize;
                counts[i] = 1 + extra;
                used += counts[i];
                fracs.push((exact - extra as f64, i));
            }
        }
        fracs.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let deficit = DRAWING_TABLE_LEN.saturating_sub(used);
        for &(_, i) in fracs.iter().take(deficit) {
            counts[i] += 1;
        }
        return counts;
    }

    // More strokes than table slots: allocate by cumulative weight boundaries.
    let mut cum = 0.0;
    let mut prev_end = 0usize;
    for (i, &w) in weights.iter().enumerate() {
        cum += w;
        let end = if i + 1 == weights.len() {
            DRAWING_TABLE_LEN
        } else {
            ((cum / total_weight) * DRAWING_TABLE_LEN as f64).round() as usize
        }
        .clamp(prev_end, DRAWING_TABLE_LEN);
        counts[i] = end - prev_end;
        prev_end = end;
    }
    counts
}
