//! Which strokes of one frame become which strokes of the next, and where
//! the rest appear from or vanish to.

use super::align::{best_alignment_coarse, refine_alignment};
use super::assign::{
    AlignScratch, MAX_HUNGARIAN_STROKES, greedy_assign_spatial, heuristic_pair_cost,
    hungarian_assign,
};
use super::stroke::{Alignment, FittedStroke, dist_sq};

/// Independent matching and alignment between one frame's strokes and the
/// next frame's, each in document order.
pub(super) struct RawTransition {
    /// For each stroke `i` in `from`: either its matched `to` index and the
    /// alignment of that stroke against it, or its collapse anchor on `to`.
    pub(super) from_match: Vec<RawMatch>,
    /// Unmatched strokes in `to` (in document order) with their collapse
    /// anchor on `from`.
    pub(super) unmatched_to: Vec<(usize, [f32; 2])>,
}

#[derive(Clone, Copy)]
pub(super) enum RawMatch {
    Matched { to_idx: usize, align: Alignment },
    Unmatched([f32; 2]),
}

pub(super) fn compute_raw_transition(
    from_raw: &[FittedStroke],
    to_raw: &[FittedStroke],
    scratch: &mut AlignScratch,
) -> RawTransition {
    let na = from_raw.len();
    let nb = to_raw.len();

    if na == 0 && nb == 0 {
        return RawTransition {
            from_match: Vec::new(),
            unmatched_to: Vec::new(),
        };
    }
    if na == 0 {
        return RawTransition {
            from_match: Vec::new(),
            unmatched_to: (0..nb).map(|j| (j, [0.0, 0.0])).collect(),
        };
    }
    if nb == 0 {
        return RawTransition {
            from_match: vec![RawMatch::Unmatched([0.0, 0.0]); na],
            unmatched_to: Vec::new(),
        };
    }

    let detailed_matrix = na * nb <= 64;
    let assignment = if na.max(nb) <= MAX_HUNGARIAN_STROKES {
        scratch.cost.clear();
        scratch.cost.resize(na * nb, 0.0);
        if detailed_matrix {
            scratch.coarse_aligns.clear();
            scratch.coarse_aligns.resize(na * nb, Alignment::IDENTITY);
        }
        for (i, a_stroke) in from_raw.iter().enumerate() {
            let row = i * nb;
            for (j, b_stroke) in to_raw.iter().enumerate() {
                scratch.cost[row + j] = if detailed_matrix {
                    let (align, c) = best_alignment_coarse(a_stroke, b_stroke);
                    scratch.coarse_aligns[row + j] = align;
                    let total = c + 1e-6 * (i as f64 - j as f64).abs();
                    if total.is_finite() { total } else { 1e30 }
                } else {
                    heuristic_pair_cost(i, a_stroke, j, b_stroke)
                };
            }
        }
        hungarian_assign(na, nb, scratch)
    } else {
        greedy_assign_spatial(from_raw, to_raw, scratch)
    };

    let mut matched_b = vec![false; nb];
    let mut from_match = Vec::with_capacity(na);

    for (i, a_stroke) in from_raw.iter().enumerate() {
        if let Some(j) = assignment[i] {
            matched_b[j] = true;
            let b_stroke = &to_raw[j];
            let coarse = if detailed_matrix {
                scratch.coarse_aligns[i * nb + j]
            } else {
                best_alignment_coarse(a_stroke, b_stroke).0
            };
            from_match.push(RawMatch::Matched {
                to_idx: j,
                align: refine_alignment(a_stroke, b_stroke, coarse),
            });
        } else {
            let anchor = nearest_point_in_frame(to_raw, a_stroke.centroid);
            from_match.push(RawMatch::Unmatched(anchor));
        }
    }

    let mut unmatched_to = Vec::new();
    for (j, b_stroke) in to_raw.iter().enumerate() {
        if !matched_b[j] {
            let anchor = nearest_point_in_frame(from_raw, b_stroke.centroid);
            unmatched_to.push((j, anchor));
        }
    }

    RawTransition {
        from_match,
        unmatched_to,
    }
}

/// Finds the nearest point to `target` across all strokes in `strokes`, using
/// per-stroke AABB distance bounds to prune strokes that cannot beat `best_d2`.
pub(super) fn nearest_point_in_frame(strokes: &[FittedStroke], target: [f32; 2]) -> [f32; 2] {
    if strokes.is_empty() {
        return [0.0, 0.0];
    }
    // Seed `best_d2` with the stroke whose centroid is closest to `target` so
    // the AABB filter prunes almost all distant strokes immediately.
    let seed_idx = strokes
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            dist_sq(a.centroid, target).total_cmp(&dist_sq(b.centroid, target))
        })
        .map_or(0, |(i, _)| i);

    let mut best = [0.0, 0.0];
    let mut best_d2 = f32::INFINITY;
    strokes[seed_idx].nearest_point_bounded(target, &mut best, &mut best_d2);

    for (i, stroke) in strokes.iter().enumerate() {
        if i == seed_idx {
            continue;
        }
        if aabb_dist_sq(stroke.aabb_min, stroke.aabb_max, target) >= best_d2 {
            continue;
        }
        stroke.nearest_point_bounded(target, &mut best, &mut best_d2);
    }
    best
}

#[inline]
fn aabb_dist_sq(min: [f32; 2], max: [f32; 2], p: [f32; 2]) -> f32 {
    let dx = (min[0] - p[0]).max(0.0).max(p[0] - max[0]);
    let dy = (min[1] - p[1]).max(0.0).max(p[1] - max[1]);
    dx * dx + dy * dy
}
