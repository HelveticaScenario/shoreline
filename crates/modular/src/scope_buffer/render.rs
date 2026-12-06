//! Rendering a planned display snapshot from a full-rate ring: the decimated
//! trace, its exact min/max envelope, voltage stats and pitch.

use super::buffer::{copy_ring_slice, ring_slices};
use super::pitch::estimate_hz_yin;
use super::snapshot::ScopeSnapshotPlan;
use super::{MIN_ACTIVE_SPAN, SCOPE_DISPLAY_POINTS, SCOPE_RING_MASK};
use modular_core::types::{ScopeActiveMode, ScopeStats};
use napi::bindgen_prelude::Float32Array;

/// A rendered trace: samples, optional per-column envelope, the trace's
/// voltage range and its populated column span.
struct Trace {
    data: Vec<f32>,
    envelope: Option<(Vec<f32>, Vec<f32>)>,
    lo: f32,
    hi: f32,
    valid_start: usize,
    valid_end: usize,
}

impl ScopeSnapshotPlan {
    /// Render the snapshot from `ring`, the planned buffer's ring or a copy of
    /// it holding the same samples for every sequence the plan reads.
    pub(crate) fn render(self, ring: &[f32]) -> (Float32Array, ScopeStats) {
        let trace = if self.avail_samples == 0 {
            let len = if self.use_envelope {
                SCOPE_DISPLAY_POINTS
            } else {
                self.req_window
            };
            Trace {
                data: vec![0.0; len],
                envelope: None,
                lo: 0.0,
                hi: 0.0,
                valid_start: 0,
                valid_end: 0,
            }
        } else if self.use_envelope {
            self.envelope_trace(ring)
        } else {
            self.full_rate_trace(ring)
        };

        let (min, max) = self.stale_envelope.unwrap_or((trace.lo, trace.hi));
        let peak_to_peak = (max - min).max(0.0);
        let mut stats = self.stats;
        stats.min = min as f64;
        stats.max = max as f64;
        stats.peak_to_peak = peak_to_peak as f64;
        stats.valid_start = trace.valid_start as u32;
        stats.valid_end = trace.valid_end as u32;
        if let Some((env_min, env_max)) = trace.envelope {
            stats.envelope_min = Some(Float32Array::new(env_min));
            stats.envelope_max = Some(Float32Array::new(env_max));
        }

        if let Some(pitch) = self.pitch.filter(|_| peak_to_peak >= MIN_ACTIVE_SPAN)
            && let Some((start, len)) = pitch.yin_range
        {
            let slice = copy_ring_slice(ring, start, len);
            let yin_hz = estimate_hz_yin(&slice, self.sample_rate);
            // YIN covers >= sample_rate / 512 (~94 Hz at 48 kHz) accurately and
            // rejects noise; below that floor, fall back to the full-rate
            // low-jitter periodic crossing tracker.
            let bass_ceiling = (self.sample_rate as f64 / 400.0).max(120.0);
            stats.detected_hz = yin_hz.or_else(|| {
                pitch
                    .fallback_hz
                    .filter(|&hz| (20.0..=bass_ceiling).contains(&hz))
            });
        }

        (Float32Array::new(trace.data), stats)
    }

    /// One column per sample (`req_window` fits the display).
    fn full_rate_trace(&self, ring: &[f32]) -> Trace {
        let (pad, avail) = (self.pad_left, self.avail_samples);
        let mut data = vec![0.0f32; self.req_window];
        let (a, b) = ring_slices(ring, self.start_seq, avail);
        data[pad..pad + a.len()].copy_from_slice(a);
        if !b.is_empty() {
            data[pad + a.len()..pad + avail].copy_from_slice(b);
        }
        let (lo, hi) = finite_range(&data[pad..pad + avail]);
        Trace {
            data,
            envelope: None,
            lo,
            hi,
            valid_start: pad,
            valid_end: pad + avail,
        }
    }

    /// Partition `req_window` into display columns of exact min/max, skipping
    /// uncaptured regions outside `[pad_left .. pad_left + avail_samples)`.
    fn envelope_trace(&self, ring: &[f32]) -> Trace {
        let cols = SCOPE_DISPLAY_POINTS;
        let req_window = self.req_window;
        let mut data = vec![0.0f32; cols];
        let mut min_b = vec![0.0f32; cols];
        let mut max_b = vec![0.0f32; cols];
        let mut global_lo = f32::MAX;
        let mut global_hi = f32::MIN;
        let is_roll = self.active_mode == ScopeActiveMode::Roll;
        let real_lo = self.pad_left;
        let real_hi = self.pad_left + self.avail_samples;
        let mut v_start = cols;
        let mut v_end = 0usize;

        for col in 0..cols {
            let b_start = (col * req_window) / cols;
            let b_end = ((col + 1) * req_window) / cols;
            let s_lo = b_start.max(real_lo);
            let s_hi = b_end.min(real_hi);
            if s_lo >= s_hi {
                continue;
            }
            if v_start == cols {
                v_start = col;
            }
            v_end = col + 1;
            let mut lo = f32::MAX;
            let mut hi = f32::MIN;
            let mut rep = 0.0f32;
            let mut rep_set = false;
            for off in s_lo..s_hi {
                let seq = self.start_seq + (off - real_lo) as u64;
                let v = ring[(seq as usize) & SCOPE_RING_MASK];
                if !v.is_finite() {
                    continue;
                }
                if !rep_set && !is_roll {
                    rep = v;
                    rep_set = true;
                }
                if is_roll {
                    rep = v;
                }
                lo = lo.min(v);
                hi = hi.max(v);
            }
            if lo <= hi {
                data[col] = rep;
                min_b[col] = lo;
                max_b[col] = hi;
                global_lo = global_lo.min(lo);
                global_hi = global_hi.max(hi);
            }
        }
        if v_start > v_end {
            v_start = 0;
        }
        if global_lo > global_hi {
            global_lo = 0.0;
            global_hi = 0.0;
        }
        Trace {
            data,
            envelope: Some((min_b, max_b)),
            lo: global_lo,
            hi: global_hi,
            valid_start: v_start,
            valid_end: v_end,
        }
    }
}

/// `(min, max)` of the finite samples in `samples`, or `(0, 0)` when none are.
fn finite_range(samples: &[f32]) -> (f32, f32) {
    let mut lo = f32::MAX;
    let mut hi = f32::MIN;
    for &v in samples.iter().filter(|v| v.is_finite()) {
        lo = lo.min(v);
        hi = hi.max(v);
    }
    if lo > hi { (0.0, 0.0) } else { (lo, hi) }
}
