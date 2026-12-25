//! Minimum-cost stroke assignment between two frames.

use super::super::DRAWING_HALF_SPAN;
use super::stroke::{Alignment, FittedStroke, dist_sq_f64};

/// Most strokes a frame may have for exact Hungarian matching; larger
/// frames fall back to spatial-grid greedy nearest-neighbor matching.
pub(super) const MAX_HUNGARIAN_STROKES: usize = 128;

/// Uniform spatial grid dimension over the fitted `[-5, 5]^2` canvas used to
/// accelerate greedy matching on high-stroke-count frames.
const GRID_DIM: usize = 16;

/// Nearest candidates collected per stroke in the fast greedy matching pass.
const GREEDY_TOP_K: usize = 16;

/// Reusable per-worker scratch buffers for parallel frame-to-frame matching.
pub(super) struct AlignScratch {
    pub(super) cost: Vec<f64>,
    pub(super) coarse_aligns: Vec<Alignment>,
    u: Vec<f64>,
    v: Vec<f64>,
    p: Vec<usize>,
    way: Vec<usize>,
    minv: Vec<f64>,
    used: Vec<bool>,
    grid_counts: [usize; GRID_DIM * GRID_DIM],
    grid_offsets: [usize; GRID_DIM * GRID_DIM + 1],
    grid_items: Vec<usize>,
    candidates: Vec<(f64, usize, usize)>,
}

impl Default for AlignScratch {
    fn default() -> Self {
        Self {
            cost: Vec::new(),
            coarse_aligns: Vec::new(),
            u: Vec::new(),
            v: Vec::new(),
            p: Vec::new(),
            way: Vec::new(),
            minv: Vec::new(),
            used: Vec::new(),
            grid_counts: [0; GRID_DIM * GRID_DIM],
            grid_offsets: [0; GRID_DIM * GRID_DIM + 1],
            grid_items: Vec::new(),
            candidates: Vec::new(),
        }
    }
}

/// Minimum-cost assignment for a flat `na x nb` cost matrix in `scratch.cost`
/// using the Hungarian algorithm (Kuhn–Munkres). Reuses scratch buffers across
/// frames to avoid per-row allocations.
pub(super) fn hungarian_assign(
    na: usize,
    nb: usize,
    scratch: &mut AlignScratch,
) -> Vec<Option<usize>> {
    let n = na.max(nb);
    let len = n + 1;
    scratch.u.clear();
    scratch.u.resize(len, 0.0);
    scratch.v.clear();
    scratch.v.resize(len, 0.0);
    scratch.p.clear();
    scratch.p.resize(len, 0);
    scratch.way.clear();
    scratch.way.resize(len, 0);
    scratch.minv.resize(len, f64::INFINITY);
    scratch.used.resize(len, false);

    let cost = &scratch.cost;
    let u = &mut scratch.u;
    let v = &mut scratch.v;
    let p = &mut scratch.p;
    let way = &mut scratch.way;
    let minv = &mut scratch.minv;
    let used = &mut scratch.used;

    for i in 1..=n {
        p[0] = i;
        let mut j0 = 0usize;
        minv[..len].fill(f64::INFINITY);
        used[..len].fill(false);

        loop {
            used[j0] = true;
            let i0 = p[j0];
            let mut delta = f64::INFINITY;
            let mut j1 = 0usize;
            let u_i0 = u[i0];
            for j in 1..=n {
                if !used[j] {
                    let c = if i0 <= na && j <= nb {
                        cost[(i0 - 1) * nb + (j - 1)]
                    } else {
                        0.0
                    };
                    let cur = c - u_i0 - v[j];
                    if cur < minv[j] {
                        minv[j] = cur;
                        way[j] = j0;
                    }
                    if minv[j] < delta {
                        delta = minv[j];
                        j1 = j;
                    }
                }
            }
            for j in 0..=n {
                if used[j] {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else {
                    minv[j] -= delta;
                }
            }
            j0 = j1;
            if p[j0] == 0 {
                break;
            }
        }

        loop {
            let j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
            if j0 == 0 {
                break;
            }
        }
    }

    let mut result = vec![None; na];
    for (j_plus_1, &row) in p.iter().enumerate().take(nb + 1).skip(1) {
        if row >= 1 && row <= na {
            result[row - 1] = Some(j_plus_1 - 1);
        }
    }
    result
}

/// Heuristic matching cost between two strokes based on centroid proximity,
/// length similarity, and a tiny index tie-breaker to preserve document order.
#[inline]
pub(super) fn heuristic_pair_cost(i: usize, a: &FittedStroke, j: usize, b: &FittedStroke) -> f64 {
    let dl = a.length() - b.length();
    finite_cost(
        dist_sq_f64(a.centroid, b.centroid) + 0.05 * dl * dl + 1e-6 * (i as f64 - j as f64).abs(),
    )
}

/// `cost`, or a cost too high to choose when it is not finite.
#[inline]
pub(super) fn finite_cost(cost: f64) -> f64 {
    if cost.is_finite() { cost } else { 1e30 }
}

/// Fast spatial-grid greedy assignment for frames with more than
/// `MAX_HUNGARIAN_STROKES` strokes. Collects the top-K cheapest neighbors per
/// stroke via a uniform 16×16 grid over `[-5, 5]^2` (reducing O(N^2 log N) to
/// O(N log N)), then greedily matches any leftover unmatched strokes.
pub(super) fn greedy_assign_spatial(
    from_raw: &[FittedStroke],
    to_raw: &[FittedStroke],
    scratch: &mut AlignScratch,
) -> Vec<Option<usize>> {
    let na = from_raw.len();
    let nb = to_raw.len();
    const CELLS: usize = GRID_DIM * GRID_DIM;
    const CELL_SIZE: f32 = (2.0 * DRAWING_HALF_SPAN) / GRID_DIM as f32;
    const INV_CELL: f32 = GRID_DIM as f32 / (2.0 * DRAWING_HALF_SPAN);

    let cell_coords = |p: [f32; 2]| -> (usize, usize) {
        let cx = (((p[0] + DRAWING_HALF_SPAN) * INV_CELL).floor() as isize)
            .clamp(0, GRID_DIM as isize - 1) as usize;
        let cy = (((p[1] + DRAWING_HALF_SPAN) * INV_CELL).floor() as isize)
            .clamp(0, GRID_DIM as isize - 1) as usize;
        (cx, cy)
    };

    // Build flat CSR grid over `to_raw` centroids in O(nb).
    scratch.grid_counts.fill(0);
    for b in to_raw {
        let (cx, cy) = cell_coords(b.centroid);
        scratch.grid_counts[cy * GRID_DIM + cx] += 1;
    }
    let mut sum = 0usize;
    for c in 0..CELLS {
        scratch.grid_offsets[c] = sum;
        sum += scratch.grid_counts[c];
    }
    scratch.grid_offsets[CELLS] = sum;
    scratch.grid_items.resize(nb, 0);
    let mut cursor = scratch.grid_offsets;
    for (j, b) in to_raw.iter().enumerate() {
        let (cx, cy) = cell_coords(b.centroid);
        let cell = cy * GRID_DIM + cx;
        scratch.grid_items[cursor[cell]] = j;
        cursor[cell] += 1;
    }

    let worst_slot = |top: &[(f64, usize); GREEDY_TOP_K]| -> (usize, f64) {
        let (pos, &(w, _)) = top
            .iter()
            .enumerate()
            .max_by(|x, y| x.1.0.total_cmp(&y.1.0))
            .unwrap();
        (pos, w)
    };

    // For each stroke `i`, find its exact top-K lowest-cost `j` using expanding
    // Chebyshev rings around its grid cell, stopping once any further ring's
    // minimum Euclidean distance squared already exceeds the K-th best cost.
    scratch.candidates.clear();
    scratch.candidates.reserve(na * GREEDY_TOP_K);
    let mut top = [(f64::INFINITY, 0usize); GREEDY_TOP_K];

    for (i, a) in from_raw.iter().enumerate() {
        let (cx0, cy0) = cell_coords(a.centroid);
        let mut count = 0usize;
        let mut worst = f64::INFINITY;
        let mut worst_pos = 0usize;

        for r in 0..GRID_DIM {
            if count == GREEDY_TOP_K && r >= 2 {
                let min_dist = (r - 1) as f32 * CELL_SIZE;
                if f64::from(min_dist * min_dist) >= worst {
                    break;
                }
            }
            let min_x = cx0.saturating_sub(r);
            let max_x = (cx0 + r).min(GRID_DIM - 1);
            let min_y = cy0.saturating_sub(r);
            let max_y = (cy0 + r).min(GRID_DIM - 1);

            for cy in min_y..=max_y {
                for cx in min_x..=max_x {
                    if cx.abs_diff(cx0).max(cy.abs_diff(cy0)) != r {
                        continue;
                    }
                    let cell = cy * GRID_DIM + cx;
                    let start = scratch.grid_offsets[cell];
                    let end = scratch.grid_offsets[cell + 1];
                    for &j in &scratch.grid_items[start..end] {
                        let c = heuristic_pair_cost(i, a, j, &to_raw[j]);
                        if count < GREEDY_TOP_K {
                            top[count] = (c, j);
                            count += 1;
                            if count == GREEDY_TOP_K {
                                (worst_pos, worst) = worst_slot(&top);
                            }
                        } else if c < worst {
                            top[worst_pos] = (c, j);
                            (worst_pos, worst) = worst_slot(&top);
                        }
                    }
                }
            }
        }
        for &(c, j) in &top[..count] {
            scratch.candidates.push((c, i, j));
        }
    }

    scratch
        .candidates
        .sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut result = vec![None; na];
    let mut used_b = vec![false; nb];
    let mut matched = 0usize;
    let target_matches = na.min(nb);
    for &(_, i, j) in &scratch.candidates {
        if result[i].is_none() && !used_b[j] {
            result[i] = Some(j);
            used_b[j] = true;
            matched += 1;
            if matched == target_matches {
                return result;
            }
        }
    }

    // Match any remaining unmatched strokes on both sides.
    let rem_a: Vec<usize> = (0..na).filter(|&i| result[i].is_none()).collect();
    let rem_b: Vec<usize> = (0..nb).filter(|&j| !used_b[j]).collect();
    if rem_a.len() * rem_b.len() <= 65_536 {
        scratch.candidates.clear();
        for &i in &rem_a {
            let a = &from_raw[i];
            for &j in &rem_b {
                scratch
                    .candidates
                    .push((heuristic_pair_cost(i, a, j, &to_raw[j]), i, j));
            }
        }
        scratch
            .candidates
            .sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        for &(_, i, j) in &scratch.candidates {
            if result[i].is_none() && !used_b[j] {
                result[i] = Some(j);
                used_b[j] = true;
            }
        }
    } else {
        for &i in &rem_a {
            let a = &from_raw[i];
            let mut best = (f64::INFINITY, None);
            for &j in &rem_b {
                if used_b[j] {
                    continue;
                }
                let c = heuristic_pair_cost(i, a, j, &to_raw[j]);
                if c < best.0 {
                    best = (c, Some(j));
                }
            }
            if let Some(j) = best.1 {
                result[i] = Some(j);
                used_b[j] = true;
            }
        }
    }

    result
}
