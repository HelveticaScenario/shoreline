//! Pairwise morph tables between adjacent frames of an animated [`super::Drawing`].
//!
//! Each pair aligns stroke order, direction, closed-loop starting points, and
//! per-stroke phase budgets so linear interpolation between the two tables
//! morphs shapes cleanly with matching pen lifts.

use super::{
    DRAWING_TABLE_LEN, Fit, Stroke, distance, distance_f64, parallel_map, parallel_map_with,
};

/// Samples per stroke used to score cyclic shift and winding alignment.
const ALIGN_SAMPLES: usize = 64;

/// Maximum stroke count for exact cubic-time Hungarian assignment; larger
/// frames fall back to spatial-grid greedy nearest-neighbor matching.
const MAX_HUNGARIAN_STROKES: usize = 128;

/// Uniform spatial grid dimension over the fitted `[-5, 5]^2` canvas used to
/// accelerate greedy matching on high-stroke-count frames.
const GRID_DIM: usize = 16;

/// Nearest candidates collected per stroke in the fast greedy matching pass.
const GREEDY_TOP_K: usize = 16;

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
    let raw_frames: Vec<Vec<FittedStroke>> = parallel_map(own_frames, 4, |f| {
        f.iter().map(|s| FittedStroke::from_raw(s, fit)).collect()
    });

    // Compute per-transition matching, alignment, and unmatched anchors in
    // parallel across all frame pairs (reusing one AlignScratch per worker),
    // then run a fast O(frames * strokes) sequential pass to propagate stroke
    // order and cumulative orientation.
    let frame_indices: Vec<usize> = (0..n).collect();
    let raw_transitions: Vec<RawTransition> =
        parallel_map_with(&frame_indices, 2, AlignScratch::default, |scratch, &k| {
            let next_frame = (k + 1) % n;
            compute_raw_transition(&raw_frames[k], &raw_frames[next_frame], scratch)
        });

    let mut plans: Vec<Vec<StrokePairRef>> = Vec::with_capacity(n);
    let mut current: Vec<OrientedStrokeRef> = (0..raw_frames[0].len())
        .map(|idx| OrientedStrokeRef {
            idx,
            align: Alignment::IDENTITY,
        })
        .collect();

    for (k, tr) in raw_transitions.iter().enumerate() {
        let next_frame = (k + 1) % n;
        let is_wrap = next_frame == 0;
        let from_raw = &raw_frames[k];
        let to_raw = &raw_frames[next_frame];
        let (pair_refs, aligned_next) =
            propagate_transition(k, &current, from_raw, next_frame, to_raw, tr, is_wrap);
        plans.push(pair_refs);
        current = aligned_next;
    }

    parallel_map(&plans, 2, |plan| {
        rasterize_pair(plan, &raw_frames, &fitted_shared)
    })
    .into_boxed_slice()
}

/// Independent raw-space matching and alignment between `raw_frames[k]` and
/// `raw_frames[(k + 1) % n]`, computed in parallel before order/orientation
/// propagation.
struct RawTransition {
    /// For each raw stroke `i` in `from`: either its matched `to` index and
    /// raw-space `(align_a, align_b)`, or its collapse anchor on `to`.
    from_match: Vec<RawMatch>,
    /// Unmatched raw strokes in `to` (in document order) with their collapse
    /// anchor on `from`.
    unmatched_to: Vec<(usize, [f32; 2])>,
}

#[derive(Clone, Copy)]
enum RawMatch {
    Matched {
        to_idx: usize,
        align_a: Alignment,
        align_b: Alignment,
    },
    Unmatched([f32; 2]),
}

fn compute_raw_transition(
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
            scratch
                .coarse_aligns
                .resize(na * nb, (Alignment::IDENTITY, Alignment::IDENTITY));
        }
        for (i, a_stroke) in from_raw.iter().enumerate() {
            let row = i * nb;
            for (j, b_stroke) in to_raw.iter().enumerate() {
                let base = if detailed_matrix {
                    let (align_a, align_b, c) = best_alignment_coarse(
                        a_stroke,
                        &a_stroke.samples,
                        b_stroke,
                        &b_stroke.samples,
                    );
                    scratch.coarse_aligns[row + j] = (align_a, align_b);
                    c
                } else {
                    let dl = a_stroke.length() - b_stroke.length();
                    f64::from(dist_sq(a_stroke.centroid, b_stroke.centroid)) + 0.05 * dl * dl
                };
                // Tiny tie-breaker keeps document order when strokes are symmetric.
                scratch.cost[row + j] = base + 1e-6 * (i as f64 - j as f64).abs();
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
            let (coarse_a, coarse_b) = if detailed_matrix {
                scratch.coarse_aligns[i * nb + j]
            } else {
                let (ca, cb, _) =
                    best_alignment_coarse(a_stroke, &a_stroke.samples, b_stroke, &b_stroke.samples);
                (ca, cb)
            };
            let (align_a, align_b) = refine_alignment(a_stroke, b_stroke, coarse_a, coarse_b);
            from_match.push(RawMatch::Matched {
                to_idx: j,
                align_a,
                align_b,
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

/// Propagates `from_refs` (order & cumulative orientation from previous frames)
/// through a precomputed [`RawTransition`] in O(na + nb) time.
fn propagate_transition(
    from_frame: usize,
    from_refs: &[OrientedStrokeRef],
    from_raw: &[FittedStroke],
    to_frame: usize,
    to_raw: &[FittedStroke],
    tr: &RawTransition,
    is_wrap: bool,
) -> (Vec<StrokePairRef>, Vec<OrientedStrokeRef>) {
    let mut pairs = Vec::with_capacity(from_refs.len() + tr.unmatched_to.len());
    let mut aligned_next = Vec::with_capacity(to_raw.len());

    for &a_ref in from_refs {
        match tr.from_match[a_ref.idx] {
            RawMatch::Matched {
                to_idx,
                align_a,
                align_b,
            } => {
                let a_closed = from_raw[a_ref.idx].closed;
                let b_closed = to_raw[to_idx].closed;
                let (final_a, mut final_b) = if !b_closed && a_closed {
                    // Closed `a` shifts directly to meet open `b`'s endpoints.
                    (align_a, Alignment::IDENTITY)
                } else {
                    // Propagate `a`'s cumulative orientation onto `b`.
                    (a_ref.align, align_b.compose(a_ref.align, b_closed))
                };
                // On the cyclic wrap back to frame 0, lock non-reversed closed
                // targets to frame 0's initial identity alignment so accumulated
                // discrete shift error never causes a seam jump at the loop end.
                if is_wrap && b_closed && !final_b.reversed {
                    final_b = Alignment::IDENTITY;
                }
                aligned_next.push(OrientedStrokeRef {
                    idx: to_idx,
                    align: final_b,
                });
                pairs.push(StrokePairRef {
                    from: StrokeSource::Raw {
                        frame: from_frame,
                        stroke: a_ref.idx,
                        align: final_a,
                    },
                    to: StrokeSource::Raw {
                        frame: to_frame,
                        stroke: to_idx,
                        align: final_b,
                    },
                });
            }
            RawMatch::Unmatched(anchor) => {
                pairs.push(StrokePairRef {
                    from: StrokeSource::Raw {
                        frame: from_frame,
                        stroke: a_ref.idx,
                        align: a_ref.align,
                    },
                    to: StrokeSource::Anchor(anchor),
                });
            }
        }
    }

    for &(j, anchor) in &tr.unmatched_to {
        aligned_next.push(OrientedStrokeRef {
            idx: j,
            align: Alignment::IDENTITY,
        });
        pairs.push(StrokePairRef {
            from: StrokeSource::Anchor(anchor),
            to: StrokeSource::Raw {
                frame: to_frame,
                stroke: j,
                align: Alignment::IDENTITY,
            },
        });
    }

    (pairs, aligned_next)
}

/// Reusable scratch buffers for frame-to-frame alignment so the propagation
/// loop avoids repeated per-frame heap allocations.
struct AlignScratch {
    cost: Vec<f64>,
    coarse_aligns: Vec<(Alignment, Alignment)>,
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

/// Structure-of-arrays 64-point stroke resample for contiguous SIMD scoring.
#[derive(Clone, Copy)]
struct Samples {
    x: [f32; ALIGN_SAMPLES],
    y: [f32; ALIGN_SAMPLES],
}

impl Samples {
    const ZERO: Self = Self {
        x: [0.0; ALIGN_SAMPLES],
        y: [0.0; ALIGN_SAMPLES],
    };
}

struct FittedStroke {
    points: Vec<[f32; 2]>,
    cum_len: Vec<f64>,
    closed: bool,
    centroid: [f32; 2],
    aabb_min: [f32; 2],
    aabb_max: [f32; 2],
    samples: Samples,
}

impl FittedStroke {
    fn from_raw(raw: &[[f32; 2]], fit: &Fit) -> Self {
        if raw.is_empty() {
            return Self::point([0.0, 0.0]);
        }
        let mut points = Vec::with_capacity(raw.len());
        let mut cum_len = Vec::with_capacity(raw.len());
        let p0 = fit.apply(&raw[0]);
        points.push(p0);
        cum_len.push(0.0);
        let mut aabb_min = p0;
        let mut aabb_max = p0;
        let (mut total, mut cx, mut cy) = (0.0f64, 0.0f64, 0.0f64);
        let mut prev = p0;
        for r in &raw[1..] {
            let cur = fit.apply(r);
            points.push(cur);
            aabb_min[0] = aabb_min[0].min(cur[0]);
            aabb_min[1] = aabb_min[1].min(cur[1]);
            aabb_max[0] = aabb_max[0].max(cur[0]);
            aabb_max[1] = aabb_max[1].max(cur[1]);
            let len = distance_f64(&prev, &cur);
            total += len;
            cum_len.push(total);
            cx += 0.5 * f64::from(prev[0] + cur[0]) * len;
            cy += 0.5 * f64::from(prev[1] + cur[1]) * len;
            prev = cur;
        }
        let centroid = if total > 0.0 {
            [(cx / total) as f32, (cy / total) as f32]
        } else {
            p0
        };
        let closed =
            points.len() >= 2 && distance(&points[0], points.last().unwrap()) <= CLOSED_EPS;
        let samples = resample_linear(&points, &cum_len, total, closed);
        Self {
            points,
            cum_len,
            closed,
            centroid,
            aabb_min,
            aabb_max,
            samples,
        }
    }

    fn point(p: [f32; 2]) -> Self {
        Self {
            points: vec![p],
            cum_len: vec![0.0],
            closed: true,
            centroid: p,
            aabb_min: p,
            aabb_max: p,
            samples: Samples {
                x: [p[0]; ALIGN_SAMPLES],
                y: [p[1]; ALIGN_SAMPLES],
            },
        }
    }

    #[inline]
    fn length(&self) -> f64 {
        *self.cum_len.last().unwrap_or(&0.0)
    }

    #[inline]
    fn start_point(&self, align: Alignment) -> [f32; 2] {
        if self.closed {
            if align.shift == 0.0 {
                self.points[0]
            } else {
                self.sample(align.shift)
            }
        } else if align.reversed {
            *self.points.last().unwrap_or(&self.points[0])
        } else {
            self.points[0]
        }
    }

    #[inline]
    fn end_point(&self, align: Alignment) -> [f32; 2] {
        if self.closed {
            if align.shift == 0.0 {
                self.points[0]
            } else {
                self.sample(align.shift)
            }
        } else if align.reversed {
            self.points[0]
        } else {
            *self.points.last().unwrap_or(&self.points[0])
        }
    }

    /// Samples at raw arc-length fraction `u` in `0..=1`.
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

    /// Updates `(best, best_d2)` if any point on this stroke is closer to
    /// `target` than `best_d2`.
    fn nearest_point_bounded(&self, target: [f32; 2], best: &mut [f32; 2], best_d2: &mut f32) {
        if self.points.len() == 1 {
            let d2 = dist_sq(self.points[0], target);
            if d2 < *best_d2 {
                *best_d2 = d2;
                *best = self.points[0];
            }
            return;
        }
        // Checking every segment with clamped t in [0, 1] covers all vertices.
        for w in self.points.windows(2) {
            let proj = project_on_segment(target, w[0], w[1]);
            let d2 = dist_sq(proj, target);
            if d2 < *best_d2 {
                *best_d2 = d2;
                *best = proj;
            }
        }
    }
}

/// Resamples a polyline at `ALIGN_SAMPLES` evenly spaced arc-length positions
/// in a single O(points + ALIGN_SAMPLES) linear scan.
fn resample_linear(points: &[[f32; 2]], cum_len: &[f64], total: f64, closed: bool) -> Samples {
    if total <= 0.0 || points.len() < 2 {
        let p = points.first().copied().unwrap_or([0.0, 0.0]);
        return Samples {
            x: [p[0]; ALIGN_SAMPLES],
            y: [p[1]; ALIGN_SAMPLES],
        };
    }
    let denom = if closed {
        ALIGN_SAMPLES as f64
    } else {
        (ALIGN_SAMPLES - 1).max(1) as f64
    };
    let step = total / denom;
    let last_seg = points.len() - 2;
    let mut seg = 0usize;
    let mut out = Samples::ZERO;
    for i in 0..ALIGN_SAMPLES {
        let target = (step * i as f64).min(total);
        while seg < last_seg && cum_len[seg + 1] < target {
            seg += 1;
        }
        let seg_len = cum_len[seg + 1] - cum_len[seg];
        let p = if seg_len > 0.0 {
            let t = ((target - cum_len[seg]) / seg_len).clamp(0.0, 1.0) as f32;
            let (a, b) = (points[seg], points[seg + 1]);
            [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
        } else {
            points[seg]
        };
        out.x[i] = p[0];
        out.y[i] = p[1];
    }
    out
}

/// Monotonic linear-scan sampler along a [`FittedStroke`] with an [`Alignment`].
/// Replaces repeated binary searches during rasterization and shift refinement.
struct StrokeCursor<'a> {
    stroke: &'a FittedStroke,
    align: Alignment,
    total: f64,
    seg: usize,
    initialized: bool,
}

impl<'a> StrokeCursor<'a> {
    #[inline]
    fn new(stroke: &'a FittedStroke, align: Alignment) -> Self {
        Self {
            stroke,
            align,
            total: stroke.length(),
            seg: 0,
            initialized: false,
        }
    }

    #[inline]
    fn sample(&mut self, u: f64) -> [f32; 2] {
        let pts = &self.stroke.points;
        if self.total <= 0.0 || pts.len() < 2 {
            return pts[0];
        }
        let v = if self.stroke.closed {
            if self.align.reversed {
                (self.align.shift - u).rem_euclid(1.0)
            } else {
                (self.align.shift + u).rem_euclid(1.0)
            }
        } else if self.align.reversed {
            (1.0 - u).clamp(0.0, 1.0)
        } else {
            u.clamp(0.0, 1.0)
        };
        let target = v * self.total;
        let cum = &self.stroke.cum_len;
        let last_seg = pts.len() - 2;

        if !self.initialized {
            let hi = cum.partition_point(|&l| l < target);
            self.seg = hi.saturating_sub(1).min(last_seg);
            self.initialized = true;
        } else if !self.align.reversed {
            if target < cum[self.seg] {
                // Wrapped across the closed-loop seam.
                self.seg = 0;
            }
            while self.seg < last_seg && cum[self.seg + 1] < target {
                self.seg += 1;
            }
        } else {
            if target > cum[self.seg + 1] {
                // Wrapped across the closed-loop seam in reverse.
                self.seg = last_seg;
            }
            while self.seg > 0 && cum[self.seg] > target {
                self.seg -= 1;
            }
        }

        let lo = self.seg;
        let seg_len = cum[lo + 1] - cum[lo];
        if seg_len <= 0.0 {
            return pts[lo];
        }
        let t = ((target - cum[lo]) / seg_len).clamp(0.0, 1.0) as f32;
        let (a, b) = (pts[lo], pts[lo + 1]);
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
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

    /// Composes `self` (applied first) followed by `next`.
    #[inline]
    fn compose(self, next: Self, closed: bool) -> Self {
        if !closed {
            return Self {
                shift: 0.0,
                reversed: self.reversed ^ next.reversed,
            };
        }
        let shift = if self.reversed {
            (self.shift - next.shift).rem_euclid(1.0)
        } else {
            (self.shift + next.shift).rem_euclid(1.0)
        };
        Self {
            shift,
            reversed: self.reversed ^ next.reversed,
        }
    }
}

#[derive(Clone, Copy)]
struct OrientedStrokeRef {
    idx: usize,
    align: Alignment,
}

#[derive(Clone, Copy)]
enum StrokeSource {
    Raw {
        frame: usize,
        stroke: usize,
        align: Alignment,
    },
    Shared(usize),
    Anchor([f32; 2]),
}

impl StrokeSource {
    #[inline]
    fn length(&self, raw_frames: &[Vec<FittedStroke>], shared: &[FittedStroke]) -> f64 {
        match *self {
            Self::Raw { frame, stroke, .. } => raw_frames[frame][stroke].length(),
            Self::Shared(idx) => shared[idx].length(),
            Self::Anchor(_) => 0.0,
        }
    }

    #[inline]
    fn is_closed(&self, raw_frames: &[Vec<FittedStroke>], shared: &[FittedStroke]) -> bool {
        match *self {
            Self::Raw { frame, stroke, .. } => raw_frames[frame][stroke].closed,
            Self::Shared(idx) => shared[idx].closed,
            Self::Anchor(_) => true,
        }
    }

    #[inline]
    fn start_point(&self, raw_frames: &[Vec<FittedStroke>], shared: &[FittedStroke]) -> [f32; 2] {
        match *self {
            Self::Raw {
                frame,
                stroke,
                align,
            } => raw_frames[frame][stroke].start_point(align),
            Self::Shared(idx) => shared[idx].start_point(Alignment::IDENTITY),
            Self::Anchor(p) => p,
        }
    }

    #[inline]
    fn end_point(&self, raw_frames: &[Vec<FittedStroke>], shared: &[FittedStroke]) -> [f32; 2] {
        match *self {
            Self::Raw {
                frame,
                stroke,
                align,
            } => raw_frames[frame][stroke].end_point(align),
            Self::Shared(idx) => shared[idx].end_point(Alignment::IDENTITY),
            Self::Anchor(p) => p,
        }
    }
}

enum SourceSampler<'a> {
    Stroke(StrokeCursor<'a>),
    Anchor([f32; 2]),
}

impl<'a> SourceSampler<'a> {
    fn new(
        source: StrokeSource,
        raw_frames: &'a [Vec<FittedStroke>],
        shared: &'a [FittedStroke],
    ) -> Self {
        match source {
            StrokeSource::Raw {
                frame,
                stroke,
                align,
            } => Self::Stroke(StrokeCursor::new(&raw_frames[frame][stroke], align)),
            StrokeSource::Shared(idx) => {
                Self::Stroke(StrokeCursor::new(&shared[idx], Alignment::IDENTITY))
            }
            StrokeSource::Anchor(p) => Self::Anchor(p),
        }
    }

    #[inline]
    fn sample(&mut self, u: f64) -> [f32; 2] {
        match self {
            Self::Stroke(cursor) => cursor.sample(u),
            Self::Anchor(p) => *p,
        }
    }
}

#[derive(Clone, Copy)]
struct StrokePairRef {
    from: StrokeSource,
    to: StrokeSource,
}

/// Coarse alignment `(for_a, for_b, mse)` at `ALIGN_SAMPLES` resolution.
/// Keeps `for_a` at identity unless `a` is closed and `b` is open (so
/// propagated orientation on `a` is preserved).
fn best_alignment_coarse(
    a: &FittedStroke,
    a_samples: &Samples,
    b: &FittedStroke,
    b_samples: &Samples,
) -> (Alignment, Alignment, f64) {
    if b.closed {
        let (align_b, cost) = best_closed_coarse(a_samples, b_samples);
        (Alignment::IDENTITY, align_b, cost)
    } else if a.closed {
        // Shift closed `a` so its seam meets open `b`'s endpoints; keep `b`
        // oriented to match.
        let (align_a, cost) = best_closed_coarse(b_samples, a_samples);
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

/// Refines a coarse alignment to 1/512 perimeter resolution for closed strokes.
fn refine_alignment(
    a: &FittedStroke,
    b: &FittedStroke,
    coarse_a: Alignment,
    coarse_b: Alignment,
) -> (Alignment, Alignment) {
    if b.closed {
        let refined_b = refine_closed(&a.samples, b, coarse_b);
        (Alignment::IDENTITY, refined_b)
    } else if a.closed {
        let refined_a = refine_closed(&b.samples, a, coarse_a);
        (refined_a, Alignment::IDENTITY)
    } else {
        (coarse_a, coarse_b)
    }
}

/// Finds the coarse cyclic shift and direction of closed `target` that best
/// matches `reference`, using doubled contiguous SoA buffers so LLVM
/// auto-vectorizes the 64-point squared-distance inner loop with no modulo.
fn best_closed_coarse(reference: &Samples, target: &Samples) -> (Alignment, f64) {
    let mut fwd_x = [0.0f32; ALIGN_SAMPLES * 2];
    let mut fwd_y = [0.0f32; ALIGN_SAMPLES * 2];
    fwd_x[..ALIGN_SAMPLES].copy_from_slice(&target.x);
    fwd_x[ALIGN_SAMPLES..].copy_from_slice(&target.x);
    fwd_y[..ALIGN_SAMPLES].copy_from_slice(&target.y);
    fwd_y[ALIGN_SAMPLES..].copy_from_slice(&target.y);

    // rev[k] = target[(N - k) % N], so rev[(N - shift) % N + i] = target[(shift + N - i) % N].
    let mut rev_x = [0.0f32; ALIGN_SAMPLES * 2];
    let mut rev_y = [0.0f32; ALIGN_SAMPLES * 2];
    rev_x[0] = target.x[0];
    rev_y[0] = target.y[0];
    for k in 1..ALIGN_SAMPLES {
        let src = ALIGN_SAMPLES - k;
        rev_x[k] = target.x[src];
        rev_y[k] = target.y[src];
    }
    rev_x.copy_within(0..ALIGN_SAMPLES, ALIGN_SAMPLES);
    rev_y.copy_within(0..ALIGN_SAMPLES, ALIGN_SAMPLES);

    let inv_n = 1.0 / ALIGN_SAMPLES as f64;
    let mut best_align = Alignment::IDENTITY;
    let mut best_cost = slice_sq_dist(&reference.x, &reference.y, &target.x, &target.y) * inv_n;

    for shift_idx in 1..ALIGN_SAMPLES {
        let c = slice_sq_dist(
            &reference.x,
            &reference.y,
            &fwd_x[shift_idx..shift_idx + ALIGN_SAMPLES],
            &fwd_y[shift_idx..shift_idx + ALIGN_SAMPLES],
        ) * inv_n;
        if c + TIE_EPS * best_cost + 1e-7 < best_cost {
            best_cost = c;
            best_align = Alignment {
                shift: shift_idx as f64 * inv_n,
                reversed: false,
            };
        }
    }

    for shift_idx in 0..ALIGN_SAMPLES {
        let s = (ALIGN_SAMPLES - shift_idx) % ALIGN_SAMPLES;
        let c = slice_sq_dist(
            &reference.x,
            &reference.y,
            &rev_x[s..s + ALIGN_SAMPLES],
            &rev_y[s..s + ALIGN_SAMPLES],
        ) * inv_n;
        if c + TIE_EPS * best_cost + 1e-7 < best_cost {
            best_cost = c;
            best_align = Alignment {
                shift: shift_idx as f64 * inv_n,
                reversed: true,
            };
        }
    }

    (best_align, best_cost)
}

#[inline]
fn slice_sq_dist(
    ax: &[f32; ALIGN_SAMPLES],
    ay: &[f32; ALIGN_SAMPLES],
    bx: &[f32],
    by: &[f32],
) -> f64 {
    let bx: &[f32; ALIGN_SAMPLES] = bx.try_into().expect("ALIGN_SAMPLES slice");
    let by: &[f32; ALIGN_SAMPLES] = by.try_into().expect("ALIGN_SAMPLES slice");
    // Four independent lane accumulators allow LLVM to emit packed SIMD FMA
    // without violating IEEE-754 float reassociation rules.
    let mut acc = [0.0f32; 4];
    for chunk in 0..(ALIGN_SAMPLES / 4) {
        let base = chunk * 4;
        for (lane, slot) in acc.iter_mut().enumerate() {
            let i = base + lane;
            let dx = ax[i] - bx[i];
            let dy = ay[i] - by[i];
            *slot += dx * dx + dy * dy;
        }
    }
    f64::from((acc[0] + acc[1]) + (acc[2] + acc[3]))
}

/// Refines `coarse` to 1/512 perimeter resolution using monotonic cursor
/// sampling.
fn refine_closed(
    reference: &Samples,
    target: &FittedStroke,
    mut best_align: Alignment,
) -> Alignment {
    let mut best_cost = mse_sampled_closed(reference, target, best_align);
    let mut step = 0.5 / ALIGN_SAMPLES as f64;
    for _ in 0..3 {
        for dir in [-1.0, 1.0] {
            let cand_shift = (best_align.shift + dir * step).rem_euclid(1.0);
            let cand = Alignment {
                shift: cand_shift,
                reversed: best_align.reversed,
            };
            let c = mse_sampled_closed(reference, target, cand);
            if c + TIE_EPS * best_cost + 1e-7 < best_cost {
                best_cost = c;
                best_align = cand;
            }
        }
        step *= 0.5;
    }
    best_align
}

fn mse_open(a: &Samples, b: &Samples, rev_b: bool) -> f64 {
    let mut sum = 0.0f64;
    if rev_b {
        for i in 0..ALIGN_SAMPLES {
            let j = ALIGN_SAMPLES - 1 - i;
            let dx = a.x[i] - b.x[j];
            let dy = a.y[i] - b.y[j];
            sum += f64::from(dx * dx + dy * dy);
        }
    } else {
        for i in 0..ALIGN_SAMPLES {
            let dx = a.x[i] - b.x[i];
            let dy = a.y[i] - b.y[i];
            sum += f64::from(dx * dx + dy * dy);
        }
    }
    sum / ALIGN_SAMPLES as f64
}

fn mse_sampled_closed(reference: &Samples, target: &FittedStroke, align: Alignment) -> f64 {
    let mut cursor = StrokeCursor::new(target, align);
    let inv = 1.0 / ALIGN_SAMPLES as f64;
    let mut sum = 0.0f64;
    for i in 0..ALIGN_SAMPLES {
        let pb = cursor.sample(i as f64 * inv);
        let dx = reference.x[i] - pb[0];
        let dy = reference.y[i] - pb[1];
        sum += f64::from(dx * dx + dy * dy);
    }
    sum / ALIGN_SAMPLES as f64
}

/// Minimum-cost assignment for a flat `na x nb` cost matrix in `scratch.cost`
/// using the Hungarian algorithm (Kuhn–Munkres). Reuses scratch buffers across
/// frames to avoid per-row allocations.
fn hungarian_assign(na: usize, nb: usize, scratch: &mut AlignScratch) -> Vec<Option<usize>> {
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
            if i0 <= na {
                let row = &cost[(i0 - 1) * nb..i0 * nb];
                for j in 1..=nb {
                    if !used[j] {
                        let cur = row[j - 1] - u_i0 - v[j];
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
                for j in (nb + 1)..=n {
                    if !used[j] {
                        let cur = -u_i0 - v[j];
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
            } else {
                for j in 1..=n {
                    if !used[j] {
                        let cur = -u_i0 - v[j];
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

/// Fast spatial-grid greedy assignment for frames with more than
/// `MAX_HUNGARIAN_STROKES` strokes. Collects the top-K cheapest neighbors per
/// stroke via a uniform 16×16 grid over `[-5, 5]^2` (reducing O(N^2 log N) to
/// O(N log N)), then greedily matches any leftover unmatched strokes.
fn greedy_assign_spatial(
    from_raw: &[FittedStroke],
    to_raw: &[FittedStroke],
    scratch: &mut AlignScratch,
) -> Vec<Option<usize>> {
    let na = from_raw.len();
    let nb = to_raw.len();
    const CELLS: usize = GRID_DIM * GRID_DIM;
    const HALF_SPAN: f32 = 5.0;
    const CELL_SIZE: f32 = (2.0 * HALF_SPAN) / GRID_DIM as f32;
    const INV_CELL: f32 = GRID_DIM as f32 / (2.0 * HALF_SPAN);

    let cell_coords = |p: [f32; 2]| -> (usize, usize) {
        let cx = (((p[0] + HALF_SPAN) * INV_CELL).floor() as isize).clamp(0, GRID_DIM as isize - 1)
            as usize;
        let cy = (((p[1] + HALF_SPAN) * INV_CELL).floor() as isize).clamp(0, GRID_DIM as isize - 1)
            as usize;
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

    let pair_cost = |i: usize, a: &FittedStroke, j: usize, b: &FittedStroke| -> f64 {
        let dl = a.length() - b.length();
        f64::from(dist_sq(a.centroid, b.centroid))
            + 0.05 * dl * dl
            + 1e-6 * (i as f64 - j as f64).abs()
    };

    // For each stroke `i`, find its exact top-K lowest-cost `j` using expanding
    // rings around its grid cell, stopping once any further cell's minimum
    // Euclidean distance squared already exceeds the K-th best cost.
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
                    if r > 0 && cx > min_x && cx < max_x && cy > min_y && cy < max_y {
                        continue;
                    }
                    let cell = cy * GRID_DIM + cx;
                    let start = scratch.grid_offsets[cell];
                    let end = scratch.grid_offsets[cell + 1];
                    for &j in &scratch.grid_items[start..end] {
                        let c = pair_cost(i, a, j, &to_raw[j]);
                        if count < GREEDY_TOP_K {
                            top[count] = (c, j);
                            count += 1;
                            if count == GREEDY_TOP_K {
                                let (pos, &(w, _)) = top
                                    .iter()
                                    .enumerate()
                                    .max_by(|x, y| x.1.0.total_cmp(&y.1.0))
                                    .unwrap();
                                worst_pos = pos;
                                worst = w;
                            }
                        } else if c < worst {
                            top[worst_pos] = (c, j);
                            let (pos, &(w, _)) = top
                                .iter()
                                .enumerate()
                                .max_by(|x, y| x.1.0.total_cmp(&y.1.0))
                                .unwrap();
                            worst_pos = pos;
                            worst = w;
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
                    .push((pair_cost(i, a, j, &to_raw[j]), i, j));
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
                let c = pair_cost(i, a, j, &to_raw[j]);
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

/// Finds the nearest point to `target` across all strokes in `strokes`, using
/// per-stroke AABB distance bounds to prune strokes that cannot beat `best_d2`.
fn nearest_point_in_frame(strokes: &[FittedStroke], target: [f32; 2]) -> [f32; 2] {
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

fn rasterize_pair(
    own_pairs: &[StrokePairRef],
    raw_frames: &[Vec<FittedStroke>],
    shared: &[FittedStroke],
) -> MorphPair {
    let total_pairs = own_pairs.len() + shared.len();
    let mut all_pairs = Vec::with_capacity(total_pairs);
    all_pairs.extend_from_slice(own_pairs);
    for idx in 0..shared.len() {
        all_pairs.push(StrokePairRef {
            from: StrokeSource::Shared(idx),
            to: StrokeSource::Shared(idx),
        });
    }

    let weights: Vec<f64> = all_pairs
        .iter()
        .map(|p| 0.5 * (p.from.length(raw_frames, shared) + p.to.length(raw_frames, shared)))
        .collect();
    let total_weight: f64 = weights.iter().sum();
    if total_weight <= 0.0 {
        return MorphPair::blank();
    }

    let counts = allocate_slots(&weights, total_weight);
    let active: Vec<(StrokePairRef, usize)> = all_pairs
        .into_iter()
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
            pair.from.is_closed(raw_frames, shared) && pair.to.is_closed(raw_frames, shared)
        } else {
            let next = active[(idx + 1) % active.len()].0;
            distance(
                &pair.from.end_point(raw_frames, shared),
                &next.from.start_point(raw_frames, shared),
            ) <= CLOSED_EPS
                && distance(
                    &pair.to.end_point(raw_frames, shared),
                    &next.to.start_point(raw_frames, shared),
                ) <= CLOSED_EPS
        };

        let mut from_sampler = SourceSampler::new(pair.from, raw_frames, shared);
        let mut to_sampler = SourceSampler::new(pair.to, raw_frames, shared);
        let inv_denom = if continuous {
            1.0 / count as f64
        } else if count > 1 {
            1.0 / (count - 1) as f64
        } else {
            0.0
        };

        for k in 0..count {
            let u = k as f64 * inv_denom;
            from.push(from_sampler.sample(u));
            to.push(to_sampler.sample(u));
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

#[inline]
fn dist_sq(a: [f32; 2], b: [f32; 2]) -> f32 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    dx * dx + dy * dy
}

#[inline]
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
