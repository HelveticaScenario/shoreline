//! Fitted strokes, their resamples, and the cursor that walks them.

use super::super::fit::Fit;
use super::super::{CLOSED_EPS, distance, distance_f64};

/// Samples per stroke used to score cyclic shift and winding alignment.
pub(super) const ALIGN_SAMPLES: usize = 64;

/// Structure-of-arrays 64-point stroke resample for contiguous SIMD scoring.
#[derive(Clone, Copy)]
pub(super) struct Samples {
    pub(super) x: [f32; ALIGN_SAMPLES],
    pub(super) y: [f32; ALIGN_SAMPLES],
}

impl Samples {
    const ZERO: Self = Self {
        x: [0.0; ALIGN_SAMPLES],
        y: [0.0; ALIGN_SAMPLES],
    };
}

/// A stroke fitted into ±5 V, with its arc lengths and an alignment resample.
pub(super) struct FittedStroke {
    points: Vec<[f32; 2]>,
    cum_len: Vec<f64>,
    pub(super) closed: bool,
    pub(super) centroid: [f32; 2],
    pub(super) aabb_min: [f32; 2],
    pub(super) aabb_max: [f32; 2],
    pub(super) samples: Samples,
}

impl FittedStroke {
    pub(super) fn from_raw(raw: &[[f32; 2]], fit: &Fit) -> Self {
        debug_assert!(raw.len() >= 2);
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

    #[inline]
    pub(super) fn length(&self) -> f64 {
        *self.cum_len.last().unwrap_or(&0.0)
    }

    /// Updates `(best, best_d2)` if any point on this stroke is closer to
    /// `target` than `best_d2`.
    pub(super) fn nearest_point_bounded(
        &self,
        target: [f32; 2],
        best: &mut [f32; 2],
        best_d2: &mut f32,
    ) {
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

/// A stroke's starting point and direction: a closed stroke starts `shift`
/// of the way around its loop, and a reversed stroke runs backwards.
#[derive(Clone, Copy, Debug)]
pub(super) struct Alignment {
    pub(super) shift: f64,
    pub(super) reversed: bool,
}

impl Alignment {
    pub(super) const IDENTITY: Self = Self {
        shift: 0.0,
        reversed: false,
    };

    /// Composes `self` (applied first) followed by `next`.
    #[inline]
    pub(super) fn compose(self, next: Self, closed: bool) -> Self {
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

/// Monotonic linear-scan sampler along a [`FittedStroke`] with an [`Alignment`],
/// for callers that sample at increasing arc-length fractions.
pub(super) struct StrokeCursor<'a> {
    stroke: &'a FittedStroke,
    align: Alignment,
    total: f64,
    seg: usize,
    initialized: bool,
}

impl<'a> StrokeCursor<'a> {
    #[inline]
    pub(super) fn new(stroke: &'a FittedStroke, align: Alignment) -> Self {
        Self {
            stroke,
            align,
            total: stroke.length(),
            seg: 0,
            initialized: false,
        }
    }

    /// The point `u` (`0..=1`) of the way along the aligned stroke.
    #[inline]
    pub(super) fn sample(&mut self, u: f64) -> [f32; 2] {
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

#[inline]
pub(super) fn dist_sq(a: [f32; 2], b: [f32; 2]) -> f32 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    dx * dx + dy * dy
}

#[inline]
pub(super) fn dist_sq_f64(a: [f32; 2], b: [f32; 2]) -> f64 {
    let dx = f64::from(b[0]) - f64::from(a[0]);
    let dy = f64::from(b[1]) - f64::from(a[1]);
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
