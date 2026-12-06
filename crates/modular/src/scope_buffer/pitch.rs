//! YIN fundamental-frequency estimation over full-rate scope slices.

/// Estimate fundamental frequency (Hz) via YIN CMNDF on a contiguous full-rate
/// slice. Runs on the main thread, never on the audio thread.
pub(super) fn estimate_hz_yin(samples: &[f32], sample_rate: f32) -> Option<f64> {
    let n = samples.len();
    if n < 32 || !sample_rate.is_finite() || sample_rate <= 0.0 {
        return None;
    }
    let max_tau = (n / 2).min(512);
    let window = (n - max_tau).min(512);
    if max_tau < 4 || window < 16 {
        return None;
    }

    // Remove DC offset so unipolar waves correlate cleanly; reject NaN/Inf.
    let mean = samples.iter().copied().sum::<f32>() / n as f32;
    if !mean.is_finite() {
        return None;
    }
    let mut energy = 0.0f32;
    for &s in &samples[..window] {
        let d = s - mean;
        energy += d * d;
    }
    if !energy.is_finite() || energy < 1e-6 {
        return None;
    }

    let mut cmndf = [1.0f32; 513];
    let mut running_sum = 0.0f32;
    for tau in 1..max_tau {
        let mut d = 0.0f32;
        for j in 0..window {
            let delta = samples[j] - samples[j + tau];
            d += delta * delta;
        }
        running_sum += d;
        cmndf[tau] = if running_sum > 0.0 {
            d * (tau as f32) / running_sum
        } else {
            1.0
        };
    }

    // First true local minimum below the YIN threshold gives the fundamental
    // rather than a subharmonic. Require `tau + 1 < max_tau` so signals just
    // below `sample_rate / max_tau` (whose CMNDF is still falling at the array
    // edge) return `None` instead of clamping sharp, letting the bass fallback
    // tracker resolve them accurately.
    const THRESHOLD: f32 = 0.15;
    let mut best_tau = None;
    let mut tau = 2;
    while tau + 1 < max_tau {
        if cmndf[tau] < THRESHOLD {
            while tau + 1 < max_tau && cmndf[tau + 1] < cmndf[tau] {
                tau += 1;
            }
            if tau + 1 < max_tau {
                best_tau = Some(tau);
            }
            break;
        }
        tau += 1;
    }

    let tau = best_tau?;
    // Parabolic interpolation around `tau` for sub-sample precision.
    // Only apply when the parabola is convex upward (`denom > 0`, true minimum)
    // and clamp the sub-sample offset to `[-0.5, 0.5]`.
    let refined_tau = if tau > 1 && tau + 1 < max_tau {
        let y0 = cmndf[tau - 1];
        let y1 = cmndf[tau];
        let y2 = cmndf[tau + 1];
        let denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if denom > 1e-9 {
            let frac = (((y0 - y2) as f64) / (denom as f64)).clamp(-0.5, 0.5);
            tau as f64 + frac
        } else {
            tau as f64
        }
    } else {
        tau as f64
    };

    if refined_tau <= 1.0 {
        return None;
    }
    let hz = sample_rate as f64 / refined_tau;
    (hz.is_finite() && hz > 0.0 && hz < sample_rate as f64 * 0.48).then_some(hz)
}
