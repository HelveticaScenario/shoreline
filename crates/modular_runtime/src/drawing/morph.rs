//! Pairwise morph tables between adjacent frames of an animated [`super::Drawing`].
//!
//! Each pair aligns stroke order, direction, closed-loop starting points, and
//! per-stroke phase budgets so linear interpolation between the two tables
//! morphs shapes cleanly with matching pen lifts.

use super::{DRAWING_TABLE_LEN, Fit, Stroke, distance};

/// Samples per stroke used to score cyclic shift and winding alignment.
const ALIGN_SAMPLES: usize = 64;

/// Maximum stroke count for exact cubic-time Hungarian assignment; larger
/// frames fall back to greedy nearest-neighbor matching.
const MAX_HUNGARIAN_STROKES: usize = 128;

/// Endpoint tolerance (in volts) for treating a stroke as closed or two
/// adjacent strokes as continuous without lifting the pen.
const CLOSED_EPS: f32 = 1e-4;

/// Relative tolerance for keeping an identity alignment when costs tie.
const TIE_EPS: f64 = 1e-6;

/// One frame-to-next-frame morph table. Matched strokes occupy identical index
/// ranges in `from` and `to`, so both share one `lifts` mask.
#[derive(Debug)]
pub(super) struct MorphPair {
    from: Box<[[f32; 2]]>,
    to: Box<[[f32; 2]]>,
    lifts: Box<[bool]>,
}

impl MorphPair {
    fn blank() -> Self {
        Self {
            from: vec![[0.0; 2]; DRAWING_TABLE_LEN].into_boxed_slice(),
            to: vec![[0.0; 2]; DRAWING_TABLE_LEN].into_boxed_slice(),
            lifts: vec![false; DRAWING_TABLE_LEN].into_boxed_slice(),
        }
    }

    /// Interpolates the pen position at `phase` (wrapping into 0–1) and blend
    /// fraction `frac` (0 = `from`, 1 = `to`).
    #[inline]
    pub(super) fn trace(&self, phase: f32, frac: f32) -> [f32; 2] {
        let wrapped = phase - phase.floor();
        let pos = if wrapped.is_finite() {
            wrapped * DRAWING_TABLE_LEN as f32
        } else {
            0.0
        };
        let i = (pos as usize).min(DRAWING_TABLE_LEN - 1);
        let a0 = self.from[i];
        let b0 = self.to[i];
        let p0 = [
            a0[0] + (b0[0] - a0[0]) * frac,
            a0[1] + (b0[1] - a0[1]) * frac,
        ];
        if self.lifts[i] {
            return p0;
        }
        let next = (i + 1) % DRAWING_TABLE_LEN;
        let a1 = self.from[next];
        let b1 = self.to[next];
        let p1 = [
            a1[0] + (b1[0] - a1[0]) * frac,
            a1[1] + (b1[1] - a1[1]) * frac,
        ];
        let t = pos - i as f32;
        [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]
    }
}

/// Builds one [`MorphPair`] for every cyclic transition `k -> (k + 1) % n`.
///
/// Alignment is propagated along `0 -> 1 -> ... -> n - 1` so adjacent pairs
/// agree on stroke orientation and closed-loop phase at shared frame
/// boundaries.
pub(super) fn build_morph_pairs(
    own_frames: &[Vec<Stroke>],
    shared: &[Stroke],
    fit: &Fit,
) -> Box<[MorphPair]> {
    let n = own_frames.len();
    if n < 2 {
        return Box::default();
    }

    let fitted_shared: Vec<FittedStroke> = shared
        .iter()
        .map(|s| FittedStroke::from_raw(s, fit))
        .collect();
    let raw_frames: Vec<Vec<FittedStroke>> = own_frames
        .iter()
        .map(|f| f.iter().map(|s| FittedStroke::from_raw(s, fit)).collect())
        .collect();

    let mut pairs = Vec::with_capacity(n);
    let mut current = raw_frames[0].clone();
    for k in 0..n {
        let next_raw = &raw_frames[(k + 1) % n];
        let (matched, aligned_next) = align_frame_pair(&current, next_raw);
        pairs.push(rasterize_pair(matched, &fitted_shared));
        current = aligned_next;
    }
    pairs.into_boxed_slice()
}

#[derive(Clone)]
struct FittedStroke {
    points: Vec<[f32; 2]>,
    cum_len: Vec<f64>,
    closed: bool,
    centroid: [f32; 2],
}

impl FittedStroke {
    fn from_raw(raw: &[[f32; 2]], fit: &Fit) -> Self {
        let points: Vec<[f32; 2]> = raw.iter().map(|p| fit.apply(p)).collect();
        Self::from_fitted(points)
    }

    fn from_fitted(points: Vec<[f32; 2]>) -> Self {
        if points.is_empty() {
            return Self::point([0.0, 0.0]);
        }
        let mut cum_len = Vec::with_capacity(points.len());
        cum_len.push(0.0);
        let (mut total, mut cx, mut cy) = (0.0f64, 0.0f64, 0.0f64);
        for w in points.windows(2) {
            let len = f64::from(distance(&w[0], &w[1]));
            total += len;
            cum_len.push(total);
            cx += 0.5 * f64::from(w[0][0] + w[1][0]) * len;
            cy += 0.5 * f64::from(w[0][1] + w[1][1]) * len;
        }
        let centroid = if total > 0.0 {
            [(cx / total) as f32, (cy / total) as f32]
        } else {
            points[0]
        };
        let closed =
            points.len() >= 2 && distance(&points[0], points.last().unwrap()) <= CLOSED_EPS;
        Self {
            points,
            cum_len,
            closed,
            centroid,
        }
    }

    fn point(p: [f32; 2]) -> Self {
        Self {
            points: vec![p],
            cum_len: vec![0.0],
            closed: true,
            centroid: p,
        }
    }

    fn length(&self) -> f64 {
        *self.cum_len.last().unwrap_or(&0.0)
    }

    fn start_point(&self) -> [f32; 2] {
        self.points[0]
    }

    fn end_point(&self) -> [f32; 2] {
        *self.points.last().unwrap_or(&self.points[0])
    }

    /// Samples at arc-length fraction `u` in `0..=1`.
    fn sample(&self, u: f64) -> [f32; 2] {
        let total = self.length();
        if total <= 0.0 || self.points.len() < 2 {
            return self.points[0];
        }
        let target = u.clamp(0.0, 1.0) * total;
        let hi = self.cum_len.partition_point(|&l| l < target);
        if hi == 0 {
            return self.points[0];
        }
        if hi >= self.points.len() {
            return *self.points.last().unwrap();
        }
        let lo = hi - 1;
        let seg_len = self.cum_len[hi] - self.cum_len[lo];
        if seg_len <= 0.0 {
            return self.points[lo];
        }
        let t = ((target - self.cum_len[lo]) / seg_len).clamp(0.0, 1.0) as f32;
        let (a, b) = (self.points[lo], self.points[hi]);
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    /// Returns a polyline with the exact same geometry, optionally rotated to
    /// start at arc-length fraction `alignment.shift` (for closed strokes) and
    /// optionally reversed.
    fn reoriented(&self, alignment: Alignment) -> Self {
        let shift = if self.closed {
            alignment.shift.rem_euclid(1.0)
        } else {
            0.0
        };
        let has_shift = self.closed && shift > 1e-9 && (1.0 - shift) > 1e-9;
        if (!has_shift && !alignment.reversed) || self.length() <= 0.0 || self.points.len() < 2 {
            return self.clone();
        }

        let mut pts = if has_shift {
            let total = self.length();
            let target = shift * total;
            let hi = self
                .cum_len
                .partition_point(|&l| l < target)
                .clamp(1, self.points.len() - 1);
            let lo = hi - 1;
            let seg_len = self.cum_len[hi] - self.cum_len[lo];
            let p_start = if seg_len > 0.0 {
                let t = ((target - self.cum_len[lo]) / seg_len).clamp(0.0, 1.0) as f32;
                let (a, b) = (self.points[lo], self.points[hi]);
                [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
            } else {
                self.points[lo]
            };

            let mut rotated = Vec::with_capacity(self.points.len() + 2);
            rotated.push(p_start);
            // Skip the final closing vertex so we do not introduce a duplicate
            // seam when wrapping across `points[0]`.
            let loop_end = self.points.len() - 1;
            for &p in &self.points[hi..loop_end] {
                if distance(rotated.last().unwrap(), &p) > 0.0 {
                    rotated.push(p);
                }
            }
            for &p in &self.points[..=lo] {
                if distance(rotated.last().unwrap(), &p) > 0.0 {
                    rotated.push(p);
                }
            }
            rotated.push(p_start);
            rotated
        } else {
            self.points.clone()
        };

        if alignment.reversed {
            pts.reverse();
        }
        Self::from_fitted(pts)
    }

    fn resample(&self, count: usize) -> Vec<[f32; 2]> {
        let denom = if self.closed {
            count as f64
        } else {
            (count - 1).max(1) as f64
        };
        (0..count).map(|i| self.sample(i as f64 / denom)).collect()
    }

    /// Nearest sampled point on this stroke to `target`.
    fn nearest_point(&self, target: [f32; 2]) -> ([f32; 2], f32) {
        let mut best = self.points[0];
        let mut best_d2 = dist_sq(best, target);
        for &p in &self.points[1..] {
            let d2 = dist_sq(p, target);
            if d2 < best_d2 {
                best_d2 = d2;
                best = p;
            }
        }
        // Also check segment projections so long straight edges snap smoothly.
        for w in self.points.windows(2) {
            let proj = project_on_segment(target, w[0], w[1]);
            let d2 = dist_sq(proj, target);
            if d2 < best_d2 {
                best_d2 = d2;
                best = proj;
            }
        }
        (best, best_d2)
    }
}

#[derive(Clone, Copy)]
struct Alignment {
    shift: f64,
    reversed: bool,
}

impl Alignment {
    const IDENTITY: Self = Self {
        shift: 0.0,
        reversed: false,
    };
}

struct StrokePair {
    from: FittedStroke,
    to: FittedStroke,
}

/// Aligns `from_strokes` and `to_strokes`, returning the matched pairs (with
/// unmatched strokes collapsed to the nearest point on the opposite frame) and
/// `to_strokes` reordered and reoriented for propagation to the next pair.
fn align_frame_pair(
    from_strokes: &[FittedStroke],
    to_strokes: &[FittedStroke],
) -> (Vec<StrokePair>, Vec<FittedStroke>) {
    let na = from_strokes.len();
    let nb = to_strokes.len();

    if na == 0 && nb == 0 {
        return (Vec::new(), Vec::new());
    }
    if na == 0 {
        let pairs = to_strokes
            .iter()
            .map(|b| StrokePair {
                from: FittedStroke::point([0.0, 0.0]),
                to: b.clone(),
            })
            .collect();
        return (pairs, to_strokes.to_vec());
    }
    if nb == 0 {
        let pairs = from_strokes
            .iter()
            .map(|a| StrokePair {
                from: a.clone(),
                to: FittedStroke::point([0.0, 0.0]),
            })
            .collect();
        return (pairs, Vec::new());
    }

    let a_samples: Vec<Vec<[f32; 2]>> = from_strokes
        .iter()
        .map(|s| s.resample(ALIGN_SAMPLES))
        .collect();
    let b_samples: Vec<Vec<[f32; 2]>> = to_strokes
        .iter()
        .map(|s| s.resample(ALIGN_SAMPLES))
        .collect();

    let detailed_matrix = na * nb <= 64;
    let mut cost = vec![vec![0.0f64; nb]; na];
    for i in 0..na {
        for j in 0..nb {
            let base = if detailed_matrix {
                let (_, _, c) = best_alignment(
                    &from_strokes[i],
                    &a_samples[i],
                    &to_strokes[j],
                    &b_samples[j],
                );
                c
            } else {
                let dl = from_strokes[i].length() - to_strokes[j].length();
                f64::from(dist_sq(from_strokes[i].centroid, to_strokes[j].centroid))
                    + 0.05 * dl * dl
            };
            // Tiny tie-breaker keeps document order when strokes are symmetric.
            cost[i][j] = base + 1e-6 * (i as f64 - j as f64).abs();
        }
    }

    let assignment = if na.max(nb) <= MAX_HUNGARIAN_STROKES {
        hungarian_assign(&cost, na, nb)
    } else {
        greedy_assign(&cost, na, nb)
    };

    let mut matched_b = vec![false; nb];
    let mut pairs = Vec::with_capacity(na.max(nb));
    let mut aligned_next = Vec::with_capacity(nb);

    for (i, a) in from_strokes.iter().enumerate() {
        if let Some(j) = assignment[i] {
            matched_b[j] = true;
            let b = &to_strokes[j];
            let (align_a, align_b, _) = best_alignment(a, &a_samples[i], b, &b_samples[j]);
            let oriented_a = a.reoriented(align_a);
            let oriented_b = b.reoriented(align_b);
            aligned_next.push(oriented_b.clone());
            pairs.push(StrokePair {
                from: oriented_a,
                to: oriented_b,
            });
        } else {
            let anchor = nearest_point_in_frame(to_strokes, a.centroid);
            pairs.push(StrokePair {
                from: a.clone(),
                to: FittedStroke::point(anchor),
            });
        }
    }

    for (j, b) in to_strokes.iter().enumerate() {
        if !matched_b[j] {
            let anchor = nearest_point_in_frame(from_strokes, b.centroid);
            aligned_next.push(b.clone());
            pairs.push(StrokePair {
                from: FittedStroke::point(anchor),
                to: b.clone(),
            });
        }
    }

    (pairs, aligned_next)
}

/// Finds the alignment `(for_a, for_b, mse)` that minimizes point-to-point
/// squared distance between `a` and `b`. Keeps `for_a` at identity unless `a`
/// is closed and `b` is open (so propagated orientation on `a` is preserved).
fn best_alignment(
    a: &FittedStroke,
    a_samples: &[[f32; 2]],
    b: &FittedStroke,
    b_samples: &[[f32; 2]],
) -> (Alignment, Alignment, f64) {
    if b.closed {
        let (align_b, cost) = best_closed_target_alignment(a_samples, b, b_samples);
        (Alignment::IDENTITY, align_b, cost)
    } else if a.closed {
        // Shift closed `a` so its seam meets open `b`'s endpoints; keep `b`
        // oriented to match.
        let (align_a, cost) = best_closed_target_alignment(b_samples, a, a_samples);
        (align_a, Alignment::IDENTITY, cost)
    } else {
        let fwd = mse_open(a_samples, b_samples, false);
        let rev = mse_open(a_samples, b_samples, true);
        if rev + TIE_EPS * fwd + 1e-7 < fwd {
            (
                Alignment::IDENTITY,
                Alignment {
                    shift: 0.0,
                    reversed: true,
                },
                rev,
            )
        } else {
            (Alignment::IDENTITY, Alignment::IDENTITY, fwd)
        }
    }
}

/// Finds the cyclic shift and direction of closed stroke `target` that best
/// matches `reference`.
fn best_closed_target_alignment(
    reference: &[[f32; 2]],
    target: &FittedStroke,
    target_samples: &[[f32; 2]],
) -> (Alignment, f64) {
    let n = reference.len();
    let mut best_align = Alignment::IDENTITY;
    let mut best_cost = mse_closed_ring(reference, target_samples, 0, false);

    for reversed in [false, true] {
        for shift_idx in 0..n {
            if !reversed && shift_idx == 0 {
                continue;
            }
            let c = mse_closed_ring(reference, target_samples, shift_idx, reversed);
            if c + TIE_EPS * best_cost + 1e-7 < best_cost {
                best_cost = c;
                best_align = Alignment {
                    shift: shift_idx as f64 / n as f64,
                    reversed,
                };
            }
        }
    }

    // Refine around the coarse shift to 1/512 perimeter resolution.
    let mut step = 0.5 / n as f64;
    for _ in 0..3 {
        for dir in [-1.0, 1.0] {
            let cand_shift = (best_align.shift + dir * step).rem_euclid(1.0);
            let c = mse_sampled_closed(reference, target, cand_shift, best_align.reversed);
            if c + TIE_EPS * best_cost + 1e-7 < best_cost {
                best_cost = c;
                best_align.shift = cand_shift;
            }
        }
        step *= 0.5;
    }

    (best_align, best_cost)
}

fn mse_open(a: &[[f32; 2]], b: &[[f32; 2]], rev_b: bool) -> f64 {
    let n = a.len();
    let mut sum = 0.0f64;
    for (i, &pa) in a.iter().enumerate() {
        let pb = if rev_b { b[n - 1 - i] } else { b[i] };
        sum += f64::from(dist_sq(pa, pb));
    }
    sum / n as f64
}

fn mse_closed_ring(a: &[[f32; 2]], b: &[[f32; 2]], shift: usize, rev_b: bool) -> f64 {
    let n = a.len();
    let mut sum = 0.0f64;
    for (i, &pa) in a.iter().enumerate() {
        let idx = if rev_b {
            (shift + n - i) % n
        } else {
            (shift + i) % n
        };
        sum += f64::from(dist_sq(pa, b[idx]));
    }
    sum / n as f64
}

fn mse_sampled_closed(a: &[[f32; 2]], b: &FittedStroke, shift: f64, rev_b: bool) -> f64 {
    let n = a.len();
    let mut sum = 0.0f64;
    for (i, &pa) in a.iter().enumerate() {
        let u = i as f64 / n as f64;
        let v = if rev_b {
            (shift - u).rem_euclid(1.0)
        } else {
            (shift + u).rem_euclid(1.0)
        };
        sum += f64::from(dist_sq(pa, b.sample(v)));
    }
    sum / n as f64
}

/// Minimum-cost assignment for a rectangular `na x nb` cost matrix using the
/// Hungarian algorithm (Kuhn–Munkres). Returns `assignment[i] = Some(j)` for
/// each matched row `i < na`.
fn hungarian_assign(cost: &[Vec<f64>], na: usize, nb: usize) -> Vec<Option<usize>> {
    let n = na.max(nb);
    let mut u = vec![0.0f64; n + 1];
    let mut v = vec![0.0f64; n + 1];
    let mut p = vec![0usize; n + 1];
    let mut way = vec![0usize; n + 1];

    for i in 1..=n {
        p[0] = i;
        let mut j0 = 0usize;
        let mut minv = vec![f64::INFINITY; n + 1];
        let mut used = vec![false; n + 1];

        loop {
            used[j0] = true;
            let i0 = p[j0];
            let mut delta = f64::INFINITY;
            let mut j1 = 0usize;
            for j in 1..=n {
                if !used[j] {
                    let c = if i0 <= na && j <= nb {
                        cost[i0 - 1][j - 1]
                    } else {
                        0.0
                    };
                    let cur = c - u[i0] - v[j];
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
    for j in 1..=nb {
        if p[j] >= 1 && p[j] <= na {
            result[p[j] - 1] = Some(j - 1);
        }
    }
    result
}

/// Greedy fallback for frames with more than `MAX_HUNGARIAN_STROKES` strokes.
fn greedy_assign(cost: &[Vec<f64>], na: usize, nb: usize) -> Vec<Option<usize>> {
    let mut pairs = Vec::with_capacity(na * nb);
    for (i, row) in cost.iter().enumerate() {
        for (j, &c) in row.iter().enumerate() {
            pairs.push((c, i, j));
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut result = vec![None; na];
    let mut used_b = vec![false; nb];
    for (_, i, j) in pairs {
        if result[i].is_none() && !used_b[j] {
            result[i] = Some(j);
            used_b[j] = true;
        }
    }
    result
}

fn nearest_point_in_frame(strokes: &[FittedStroke], target: [f32; 2]) -> [f32; 2] {
    let mut best = [0.0, 0.0];
    let mut best_d2 = f32::INFINITY;
    for stroke in strokes {
        let (p, d2) = stroke.nearest_point(target);
        if d2 < best_d2 {
            best_d2 = d2;
            best = p;
        }
    }
    best
}

fn rasterize_pair(mut own_pairs: Vec<StrokePair>, shared: &[FittedStroke]) -> MorphPair {
    own_pairs.extend(shared.iter().map(|s| StrokePair {
        from: s.clone(),
        to: s.clone(),
    }));
    let weights: Vec<f64> = own_pairs
        .iter()
        .map(|p| 0.5 * (p.from.length() + p.to.length()))
        .collect();
    let total_weight: f64 = weights.iter().sum();
    if total_weight <= 0.0 {
        return MorphPair::blank();
    }

    let counts = allocate_slots(&weights, total_weight);
    let active: Vec<(&StrokePair, usize)> = own_pairs
        .iter()
        .zip(counts)
        .filter(|&(_, count)| count > 0)
        .collect();
    if active.is_empty() {
        return MorphPair::blank();
    }

    let mut from = Vec::with_capacity(DRAWING_TABLE_LEN);
    let mut to = Vec::with_capacity(DRAWING_TABLE_LEN);
    let mut lifts = Vec::with_capacity(DRAWING_TABLE_LEN);

    for (idx, &(pair, count)) in active.iter().enumerate() {
        let continuous = if active.len() == 1 {
            pair.from.closed && pair.to.closed
        } else {
            let next = active[(idx + 1) % active.len()].0;
            distance(&pair.from.end_point(), &next.from.start_point()) <= CLOSED_EPS
                && distance(&pair.to.end_point(), &next.to.start_point()) <= CLOSED_EPS
        };

        for k in 0..count {
            let u = if continuous {
                k as f64 / count as f64
            } else if count > 1 {
                k as f64 / (count - 1) as f64
            } else {
                0.0
            };
            from.push(pair.from.sample(u));
            to.push(pair.to.sample(u));
            lifts.push(k + 1 == count && !continuous);
        }
    }

    debug_assert_eq!(from.len(), DRAWING_TABLE_LEN);
    debug_assert_eq!(to.len(), DRAWING_TABLE_LEN);
    debug_assert_eq!(lifts.len(), DRAWING_TABLE_LEN);

    MorphPair {
        from: from.into_boxed_slice(),
        to: to.into_boxed_slice(),
        lifts: lifts.into_boxed_slice(),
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

fn dist_sq(a: [f32; 2], b: [f32; 2]) -> f32 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    dx * dx + dy * dy
}

fn project_on_segment(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> [f32; 2] {
    let abx = b[0] - a[0];
    let aby = b[1] - a[1];
    let len2 = abx * abx + aby * aby;
    if len2 <= 0.0 {
        return a;
    }
    let t = (((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2).clamp(0.0, 1.0);
    [a[0] + abx * t, a[1] + aby * t]
}
