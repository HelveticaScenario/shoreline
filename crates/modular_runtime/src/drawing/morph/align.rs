//! Choosing where a matched stroke starts and which way it runs, so it morphs
//! onto its partner without twisting.

use super::stroke::{ALIGN_SAMPLES, Alignment, FittedStroke, Samples, StrokeCursor, dist_sq_f64};

/// Relative tolerance for keeping an identity alignment when costs tie.
const TIE_EPS: f64 = 1e-6;

/// Whether a candidate costing `cost` clearly beats the best so far, so a
/// near tie keeps the earlier alignment.
#[inline]
fn beats(cost: f64, best: f64) -> bool {
    cost + TIE_EPS * best + 1e-7 < best
}

/// Coarse alignment of `b` against `a` at `ALIGN_SAMPLES` resolution, and its
/// mean squared distance. When `a` is closed and `b` open, the cost is that of
/// `a`'s best seam, and `b` keeps its own direction.
pub(super) fn best_alignment_coarse(a: &FittedStroke, b: &FittedStroke) -> (Alignment, f64) {
    if b.closed {
        best_closed_coarse(&a.samples, &b.samples)
    } else if a.closed {
        let (_, cost) = best_closed_coarse(&b.samples, &a.samples);
        (Alignment::IDENTITY, cost)
    } else {
        let fwd = slice_sq_dist(&a.samples.x, &a.samples.y, &b.samples.x, &b.samples.y)
            / ALIGN_SAMPLES as f64;
        let rev = mse_open_reversed(&a.samples, &b.samples);
        if beats(rev, fwd) {
            (
                Alignment {
                    shift: 0.0,
                    reversed: true,
                },
                rev,
            )
        } else {
            (Alignment::IDENTITY, fwd)
        }
    }
}

/// Refines `coarse` for `b` to 1/512 perimeter resolution when `b` is closed.
pub(super) fn refine_alignment(a: &FittedStroke, b: &FittedStroke, coarse: Alignment) -> Alignment {
    if b.closed {
        refine_closed(&a.samples, b, coarse)
    } else {
        coarse
    }
}

/// The direction of open `b` that best follows closed `a` run with `align_a`.
pub(super) fn open_direction(a: &FittedStroke, align_a: Alignment, b: &FittedStroke) -> Alignment {
    let mut cursor = StrokeCursor::new(a, align_a);
    let inv = 1.0 / (ALIGN_SAMPLES - 1) as f64;
    let (mut fwd, mut rev) = (0.0f64, 0.0f64);
    for i in 0..ALIGN_SAMPLES {
        let p = cursor.sample(i as f64 * inv);
        let j = ALIGN_SAMPLES - 1 - i;
        fwd += dist_sq_f64(p, [b.samples.x[i], b.samples.y[i]]);
        rev += dist_sq_f64(p, [b.samples.x[j], b.samples.y[j]]);
    }
    Alignment {
        shift: 0.0,
        reversed: beats(rev, fwd),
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
        if beats(c, best_cost) {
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
        if beats(c, best_cost) {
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
        let base_shift = best_align.shift;
        for dir in [-1.0, 1.0] {
            let cand_shift = (base_shift + dir * step).rem_euclid(1.0);
            let cand = Alignment {
                shift: cand_shift,
                reversed: best_align.reversed,
            };
            let c = mse_sampled_closed(reference, target, cand);
            if beats(c, best_cost) {
                best_cost = c;
                best_align = cand;
            }
        }
        step *= 0.5;
    }
    best_align
}

fn mse_open_reversed(a: &Samples, b: &Samples) -> f64 {
    let mut sum = 0.0f64;
    for i in 0..ALIGN_SAMPLES {
        let j = ALIGN_SAMPLES - 1 - i;
        sum += dist_sq_f64([a.x[i], a.y[i]], [b.x[j], b.y[j]]);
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
