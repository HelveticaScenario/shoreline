//! Display snapshots: planned from a [`ScopeBuffer`]'s state in O(1) under the
//! scope lock and rendered off-lock from a copy of its ring.

use super::buffer::{copy_ring_into, finite_range_opt, ring_slices};
use super::pitch::estimate_hz_yin;
use super::{
    MIN_ACTIVE_SPAN, SCOPE_DISPLAY_POINTS, SCOPE_RAW_MAX_POINTS, SCOPE_RING_CAPACITY,
    SCOPE_RING_MASK, ScopeBuffer, YIN_SLICE_LEN,
};
use modular_core::types::{OutputType, ScopeActiveMode, ScopeMode, ScopeStats};
use napi::bindgen_prelude::Float32Array;

/// Everything a display snapshot needs from a [`ScopeBuffer`] except its ring
/// samples. Taken under the scope lock without reading the ring.
pub(crate) struct ScopeSnapshotPlan {
    /// The ring this plan reads: [`ScopeBuffer::ring_id`].
    pub(crate) ring_id: u64,
    active_mode: ScopeActiveMode,
    req_window: usize,
    /// Ring sequence of the first real sample in the window.
    start_seq: u64,
    /// Real samples in the window (at most `req_window`).
    avail_samples: usize,
    /// Uncaptured leading samples before `start_seq`: non-zero only in `ROLL`
    /// while the ring holds fewer than `req_window` samples.
    pad_left: usize,
    use_envelope: bool,
    /// The live envelope follower's `(min, max)`, reported in place of the
    /// trace's when the capture is stale.
    stale_envelope: Option<(f32, f32)>,
    /// Pitch inputs for a CV display trace, used when it swings enough.
    pitch: Option<PitchPlan>,
    sample_rate: f32,
    /// Every stat but the ones the trace decides.
    stats: ScopeStats,
}

struct PitchPlan {
    /// Ring range `(start_seq, len)` fed to YIN.
    yin_range: Option<(u64, usize)>,
    /// Frequency from the full-rate periodic zero-crossing tracker (covers
    /// bass below YIN's `max_tau` floor).
    fallback_hz: Option<f64>,
}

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

impl ScopeBuffer {
    fn effective_ms_per_frame(&self) -> f32 {
        (self.window_samples as f32 / self.sample_rate) * 1000.0
    }

    fn active_mode(&self) -> ScopeActiveMode {
        match self.trigger_mode {
            None => ScopeActiveMode::Roll,
            Some(ScopeMode::Trig) => {
                if self
                    .completed_capture
                    .is_some_and(|cap| self.capture_valid(cap))
                    || self.pending_trigger.is_some()
                {
                    ScopeActiveMode::Trig
                } else {
                    ScopeActiveMode::Wait
                }
            }
            Some(ScopeMode::Single) => {
                if self.completed_capture.is_some() && !self.single_armed {
                    ScopeActiveMode::Single
                } else {
                    ScopeActiveMode::Arm
                }
            }
        }
    }

    /// Plan this buffer's display snapshot without touching the ring.
    ///
    /// When the ring holds fewer samples than the requested timebase window,
    /// the trace keeps the true horizontal scale and marks only
    /// `[valid_start .. valid_end)` as populated (right-aligned in `ROLL`,
    /// left-aligned at the trigger edge in `TRIG`/`SINGLE`).
    pub(crate) fn snapshot_plan(&self) -> ScopeSnapshotPlan {
        let active_mode = self.active_mode();
        let req_window = self.window_samples.max(16);

        let (start_seq, avail_samples, pad_left, raw_trigger_offset) = match active_mode {
            ScopeActiveMode::Roll => {
                let avail =
                    (self.total_written.min(SCOPE_RING_CAPACITY as u64) as usize).min(req_window);
                let start = self.total_written.saturating_sub(avail as u64);
                (start, avail, req_window - avail, 0.0f32)
            }
            ScopeActiveMode::Trig | ScopeActiveMode::Single => {
                if let Some(cap) = self.completed_capture
                    && self.capture_valid(cap)
                {
                    let avail = self.capture_available_samples(cap).min(req_window);
                    (cap.start_seq, avail, 0usize, cap.offset)
                } else if active_mode == ScopeActiveMode::Trig
                    && let Some(pending) = self.pending_trigger
                {
                    let avail = self.capture_available_samples(pending).min(req_window);
                    (pending.start_seq, avail, 0usize, pending.offset)
                } else {
                    (0, 0, 0, 0.0)
                }
            }
            ScopeActiveMode::Wait | ScopeActiveMode::Arm => (0, 0, 0, 0.0),
        };

        let max_display = if self.raw_full_rate {
            SCOPE_RAW_MAX_POINTS
        } else {
            SCOPE_DISPLAY_POINTS
        };
        let use_envelope = req_window > max_display;
        let display_samples = if use_envelope {
            SCOPE_DISPLAY_POINTS
        } else {
            req_window
        };

        let frame_s = self.effective_ms_per_frame() / 1000.0;
        let stale_samples = ((0.25_f32.max(frame_s * 1.5)) * self.sample_rate) as u32;
        // Held single-shot (`ScopeActiveMode::Single`) keeps the frozen shot's stats;
        // `Arm`, `Wait`, and stalled `Trig` report the live untriggered envelope.
        let capture_is_stale = matches!(active_mode, ScopeActiveMode::Wait | ScopeActiveMode::Arm)
            || (active_mode == ScopeActiveMode::Trig && self.samples_since_capture > stale_samples);
        let stale_envelope = (capture_is_stale && self.analysis.env_initialized)
            .then_some((self.analysis.env_min, self.analysis.env_max));

        let trigger_level = if self.is_trigger_follower || self.trigger_mode.is_none() {
            None
        } else {
            Some(self.trigger_level as f64)
        };

        // YIN always reads a full-rate slice of the ring, at any timebase: a
        // held `Single` slices its frozen capture so the pitch stays frozen,
        // live modes the latest `YIN_SLICE_LEN` continuous samples.
        let pitch = (!self.raw_full_rate && self.output_type == OutputType::Cv).then(|| {
            let (slice_start, avail) =
                if active_mode == ScopeActiveMode::Single && avail_samples > 0 {
                    let avail = self
                        .valid_held_single()
                        .map(|c| self.capture_available_samples(c))
                        .unwrap_or(0);
                    (start_seq, avail)
                } else {
                    let avail = self
                        .total_written
                        .saturating_sub(self.continuous_start)
                        .min(SCOPE_RING_CAPACITY as u64) as usize;
                    let len = avail.min(YIN_SLICE_LEN);
                    (self.total_written - len as u64, avail)
                };
            let len = avail.min(YIN_SLICE_LEN);
            PitchPlan {
                yin_range: (len >= 64).then_some((slice_start, len)),
                fallback_hz: (self.analysis.audio_streak >= 3
                    && self.analysis.samples_since_crossing
                        <= self.analysis.audio_max_period_samples)
                    .then(|| self.analysis.periodic_median_period_samples())
                    .flatten()
                    .map(|p| (self.sample_rate / p) as f64),
            }
        });

        let trigger_offset = if active_mode == ScopeActiveMode::Roll {
            0.0
        } else if use_envelope {
            (raw_trigger_offset as f64) * (display_samples as f64 / req_window as f64)
        } else {
            raw_trigger_offset as f64
        };

        let stats = ScopeStats {
            min: 0.0,
            max: 0.0,
            peak_to_peak: 0.0,
            written_samples: self.total_written as f64,
            trigger_offset,
            ms_per_frame: self.effective_ms_per_frame() as f64,
            display_samples: display_samples as u32,
            valid_start: 0,
            valid_end: 0,
            active_mode,
            trigger_level,
            detected_hz: None,
            chord_name: None,
            bounds: self.bounds.map(|(lo, hi)| (lo as f64, hi as f64)),
            output_type: self.output_type,
            timebase_label: self.musical_division.map(|d| d.label().to_string()),
            envelope_min: None,
            envelope_max: None,
        };

        ScopeSnapshotPlan {
            ring_id: self.ring_id,
            active_mode,
            req_window,
            start_seq,
            avail_samples,
            pad_left,
            use_envelope,
            stale_envelope,
            pitch,
            sample_rate: self.sample_rate,
            stats,
        }
    }

    /// Plan and render a snapshot straight from this buffer's own ring.
    #[cfg(test)]
    pub(crate) fn snapshot(&self) -> (Float32Array, ScopeStats) {
        self.snapshot_plan().render(&self.ring)
    }

    #[cfg(test)]
    pub(crate) fn get_buffer(&self) -> Float32Array {
        self.snapshot().0
    }

    #[cfg(test)]
    pub(crate) fn compute_stats(&self) -> ScopeStats {
        self.snapshot().1
    }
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
            let mut scratch = [0.0f32; YIN_SLICE_LEN];
            copy_ring_into(ring, start, &mut scratch[..len]);
            let yin_hz = estimate_hz_yin(&scratch[..len], self.sample_rate);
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
        let (lo, hi) = finite_range_opt(&data[pad..pad + avail]).unwrap_or((0.0, 0.0));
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
