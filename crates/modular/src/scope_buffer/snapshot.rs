//! Display snapshots: the decimated trace, min/max envelope and stats sent
//! to the renderer.

use super::pitch::estimate_hz_yin;
use super::{
    AUDIO_MAX_PERIOD_MS, MIN_ACTIVE_SPAN, SCOPE_DISPLAY_POINTS, SCOPE_RAW_MAX_POINTS,
    SCOPE_RING_CAPACITY, SCOPE_RING_MASK, ScopeBuffer, YIN_SLICE_LEN,
};
use modular_core::types::{OutputType, ScopeActiveMode, ScopeMode, ScopeStats};
use napi::bindgen_prelude::Float32Array;

/// Intermediate snapshot extracted while holding the `scope_collection` lock,
/// allowing expensive YIN pitch detection to run after releasing the lock.
pub(crate) struct ScopeSnapshotWork {
    pub(crate) data: Float32Array,
    pub(crate) stats: ScopeStats,
    /// Full-rate samples for main-thread YIN pitch estimation (`None` when not needed).
    pub(crate) yin_slice: Option<Vec<f32>>,
    pub(crate) sample_rate: f32,
    /// Fallback frequency from the full-rate periodic zero-crossing tracker
    /// (covers bass frequencies below YIN's `max_tau` floor).
    pub(crate) fallback_hz: Option<f64>,
}

impl ScopeSnapshotWork {
    /// Finish pitch estimation outside the scope lock and return the final
    /// `(Float32Array, ScopeStats)` pair.
    pub(crate) fn finish(mut self) -> (Float32Array, ScopeStats) {
        if let Some(slice) = self.yin_slice.as_deref() {
            let yin_hz = estimate_hz_yin(slice, self.sample_rate);
            // YIN covers >= sample_rate / 512 (~94 Hz at 48 kHz) accurately and
            // rejects noise; below that floor, fall back to the full-rate
            // low-jitter periodic crossing tracker.
            let bass_ceiling = (self.sample_rate as f64 / 400.0).max(120.0);
            self.stats.detected_hz = yin_hz.or_else(|| {
                self.fallback_hz
                    .filter(|&hz| (20.0..=bass_ceiling).contains(&hz))
            });
        }
        (self.data, self.stats)
    }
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

    /// Extract the display trace (at most `SCOPE_DISPLAY_POINTS` columns),
    /// min/max envelope when decimated, voltage stats, and an optional
    /// full-rate slice for off-lock YIN pitch estimation.
    ///
    /// When the ring holds fewer samples than the requested timebase window,
    /// the returned trace preserves the true horizontal scale and marks only
    /// `[valid_start .. valid_end)` as populated (right-aligned in `ROLL`,
    /// left-aligned at the trigger edge in `TRIG`/`SINGLE`) instead of
    /// stretching partial data or drawing flat zero padding.
    pub(crate) fn snapshot_work(&self) -> ScopeSnapshotWork {
        let active_mode = self.active_mode();
        let req_window = self.window_samples.max(16);

        // Resolve the real samples available inside the `req_window` frame:
        // - `start_seq`: ring sequence of the first real sample
        // - `avail_samples`: how many real samples exist (<= req_window)
        // - `pad_left`: uncaptured leading samples before `start_seq` (non-zero
        //   only in `ROLL` when the ring has fewer than `req_window` samples)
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

        let has_valid_trace = avail_samples > 0;
        let max_display = if self.raw_full_rate {
            SCOPE_RAW_MAX_POINTS
        } else {
            SCOPE_DISPLAY_POINTS
        };
        let use_envelope = req_window > max_display;
        let (
            data_vec,
            env_min_vec,
            env_max_vec,
            trace_min,
            trace_max,
            display_samples,
            valid_start,
            valid_end,
        ) = if !has_valid_trace {
            let len = if use_envelope {
                SCOPE_DISPLAY_POINTS
            } else {
                req_window
            };
            (vec![0.0f32; len], None, None, 0.0f32, 0.0f32, len, 0, 0)
        } else if !use_envelope {
            // Full-rate: one column per sample (<= 1024 samples).
            let mut data = vec![0.0f32; req_window];
            let (a, b) = self.ring_slices(start_seq, avail_samples);
            data[pad_left..pad_left + a.len()].copy_from_slice(a);
            if !b.is_empty() {
                data[pad_left + a.len()..pad_left + avail_samples].copy_from_slice(b);
            }
            let mut lo = f32::MAX;
            let mut hi = f32::MIN;
            for &v in &data[pad_left..pad_left + avail_samples] {
                if v.is_finite() {
                    if v < lo {
                        lo = v;
                    }
                    if v > hi {
                        hi = v;
                    }
                }
            }
            if lo > hi {
                lo = 0.0;
                hi = 0.0;
            }
            (
                data,
                None,
                None,
                lo,
                hi,
                req_window,
                pad_left,
                pad_left + avail_samples,
            )
        } else {
            // Decimated envelope: partition `req_window` into 1024 exact
            // min/max buckets; skip uncaptured regions outside
            // `[pad_left .. pad_left + avail_samples)`.
            let cols = SCOPE_DISPLAY_POINTS;
            let mut data = vec![0.0f32; cols];
            let mut min_b = vec![0.0f32; cols];
            let mut max_b = vec![0.0f32; cols];
            let mut global_lo = f32::MAX;
            let mut global_hi = f32::MIN;
            let is_roll = active_mode == ScopeActiveMode::Roll;
            let real_lo = pad_left;
            let real_hi = pad_left + avail_samples;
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
                    let seq = start_seq + (off - real_lo) as u64;
                    let v = self.ring[(seq as usize) & SCOPE_RING_MASK];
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
                    if v < lo {
                        lo = v;
                    }
                    if v > hi {
                        hi = v;
                    }
                }
                if lo <= hi {
                    data[col] = rep;
                    min_b[col] = lo;
                    max_b[col] = hi;
                    if lo < global_lo {
                        global_lo = lo;
                    }
                    if hi > global_hi {
                        global_hi = hi;
                    }
                }
            }
            if v_start > v_end {
                v_start = 0;
            }
            if global_lo > global_hi {
                global_lo = 0.0;
                global_hi = 0.0;
            }
            (
                data,
                Some(min_b),
                Some(max_b),
                global_lo,
                global_hi,
                cols,
                v_start,
                v_end,
            )
        };

        let frame_s = self.effective_ms_per_frame() / 1000.0;
        let stale_samples = ((0.25_f32.max(frame_s * 1.5)) * self.sample_rate) as u32;
        // Held single-shot (`ScopeActiveMode::Single`) keeps the frozen shot's stats;
        // `Arm`, `Wait`, and stalled `Trig` report the live untriggered envelope.
        let capture_is_stale = matches!(active_mode, ScopeActiveMode::Wait | ScopeActiveMode::Arm)
            || (active_mode == ScopeActiveMode::Trig && self.samples_since_capture > stale_samples);

        let (min, max) = if capture_is_stale && self.env_initialized {
            (self.env_min, self.env_max)
        } else {
            (trace_min, trace_max)
        };
        let peak_to_peak = (max - min).max(0.0);

        let trigger_level = if self.is_trigger_follower || self.trigger_mode.is_none() {
            None
        } else {
            Some(self.trigger_level as f64)
        };

        // Always feed YIN a full-rate slice from `ring` (at any timebase!):
        // - Held `Single`: slice from the frozen capture so pitch stays frozen.
        // - Live modes: slice the latest `YIN_SLICE_LEN` continuous samples.
        let recent_cutoff = ((AUDIO_MAX_PERIOD_MS / 1000.0) * self.sample_rate) as u32;
        let (yin_slice, fallback_hz) = if !self.raw_full_rate
            && self.output_type == OutputType::Cv
            && peak_to_peak >= MIN_ACTIVE_SPAN
        {
            let slice = if active_mode == ScopeActiveMode::Single && has_valid_trace {
                let avail = self
                    .completed_capture
                    .filter(|&c| self.capture_valid(c))
                    .map(|c| self.capture_available_samples(c))
                    .unwrap_or(0);
                let len = avail.min(YIN_SLICE_LEN);
                (len >= 64).then(|| self.copy_ring_slice(start_seq, len))
            } else {
                let avail = self
                    .total_written
                    .saturating_sub(self.continuous_start)
                    .min(SCOPE_RING_CAPACITY as u64) as usize;
                let len = avail.min(YIN_SLICE_LEN);
                (len >= 64).then(|| self.copy_ring_slice(self.total_written - len as u64, len))
            };
            let fb = (self.audio_streak >= 3 && self.samples_since_crossing <= recent_cutoff)
                .then(|| self.periodic_median_period_samples())
                .flatten()
                .map(|p| (self.sample_rate / p) as f64);
            (slice, fb)
        } else {
            (None, None)
        };

        let trigger_offset = if active_mode == ScopeActiveMode::Roll {
            0.0
        } else if use_envelope {
            (raw_trigger_offset as f64) * (display_samples as f64 / req_window as f64)
        } else {
            raw_trigger_offset as f64
        };

        let stats = ScopeStats {
            min: min as f64,
            max: max as f64,
            peak_to_peak: peak_to_peak as f64,
            written_samples: self.total_written as f64,
            trigger_offset,
            ms_per_frame: self.effective_ms_per_frame() as f64,
            display_samples: display_samples as u32,
            valid_start: valid_start as u32,
            valid_end: valid_end as u32,
            active_mode,
            trigger_level,
            detected_hz: None,
            chord_name: None,
            bounds: self.bounds.map(|(lo, hi)| (lo as f64, hi as f64)),
            output_type: self.output_type,
            timebase_label: self.musical_division.map(|d| d.label().to_string()),
            envelope_min: env_min_vec.map(Float32Array::new),
            envelope_max: env_max_vec.map(Float32Array::new),
        };

        ScopeSnapshotWork {
            data: Float32Array::new(data_vec),
            stats,
            yin_slice,
            sample_rate: self.sample_rate,
            fallback_hz,
        }
    }

    #[cfg(test)]
    pub(crate) fn get_buffer(&self) -> Float32Array {
        self.snapshot_work().data
    }

    #[cfg(test)]
    pub(crate) fn compute_stats(&self) -> ScopeStats {
        self.snapshot_work().finish().1
    }
}
