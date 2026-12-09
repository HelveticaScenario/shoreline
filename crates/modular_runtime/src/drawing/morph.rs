//! Morphs between adjacent frames of an animated [`super::Drawing`].
//!
//! Every frame gets one table of its own, its strokes in an order and
//! alignment planned so that matched strokes run the same way in neighbouring
//! frames. The morph from frame `k` to frame `k + 1` starts on frame `k`'s
//! table and ends on frame `k + 1`'s, so playback runs on without a jump as it
//! passes each frame.

mod align;
mod assign;
mod canon;
mod pair;
mod plan;
mod stroke;
#[cfg(test)]
mod tests;
mod transition;

use super::fit::Fit;
use super::{Stroke, parallel_map, parallel_map_with};
use assign::AlignScratch;
use canon::CanonFrame;
use pair::MorphPair;
use stroke::FittedStroke;
use transition::{RawTransition, compute_raw_transition};

/// The morphs around every pair of neighbouring frames, the last frame back to
/// the first included.
#[derive(Debug)]
pub(super) struct Morphs {
    frames: Box<[CanonFrame]>,
    /// `pairs[k]` morphs frame `k` into frame `(k + 1) % n`.
    pairs: Box<[MorphPair]>,
}

impl Morphs {
    /// The morphs of a drawing with two or more frames, or `None`.
    pub(super) fn build(own_frames: &[Vec<Stroke>], shared: &[Stroke], fit: &Fit) -> Option<Self> {
        let n = own_frames.len();
        if n < 2 {
            return None;
        }
        let fitted_shared: Vec<FittedStroke> = shared
            .iter()
            .map(|s| FittedStroke::from_raw(s, fit))
            .collect();
        let raw_frames: Vec<Vec<FittedStroke>> = parallel_map(own_frames, 4, |f| {
            f.iter().map(|s| FittedStroke::from_raw(s, fit)).collect()
        });

        // Matching runs in parallel across frame pairs (one scratch per
        // worker); planning each frame's order is a quick sequential pass.
        let frame_indices: Vec<usize> = (0..n).collect();
        let transitions: Vec<RawTransition> =
            parallel_map_with(&frame_indices, 2, AlignScratch::default, |scratch, &k| {
                compute_raw_transition(&raw_frames[k], &raw_frames[(k + 1) % n], scratch)
            });
        let orders = plan::canonical_orders(&raw_frames, &transitions);

        let frames: Box<[CanonFrame]> = parallel_map(&frame_indices, 4, |&k| {
            CanonFrame::new(&orders[k], &raw_frames[k], &fitted_shared)
        })
        .into_boxed_slice();
        let pairs = parallel_map(&frame_indices, 4, |&k| {
            let next = (k + 1) % n;
            let segments = plan::pair_segments(
                (&orders[k], &raw_frames[k]),
                (&orders[next], &raw_frames[next]),
                &transitions[k],
                fitted_shared.len(),
            );
            MorphPair::new(&segments, &frames[k], &frames[next])
        })
        .into_boxed_slice();
        Some(Self { frames, pairs })
    }

    /// The pen position at `phase`, morphing across neighbouring frames at
    /// continuous position `frame_pos`, which wraps both ways.
    #[inline]
    pub(super) fn trace(&self, phase: f32, frame_pos: f64) -> [f32; 2] {
        let count = self.pairs.len();
        let pos = if frame_pos.is_finite() {
            frame_pos
        } else {
            0.0
        };
        let wrapped = pos.rem_euclid(count as f64);
        let wrapped = if wrapped >= count as f64 {
            0.0
        } else {
            wrapped
        };
        let idx = wrapped as usize;
        let frac = (wrapped - idx as f64) as f32;
        let next = (idx + 1) % count;
        self.pairs[idx].trace(
            phase,
            frac,
            &self.frames[idx].points,
            &self.frames[next].points,
        )
    }
}
