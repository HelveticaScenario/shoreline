//! Display snapshots: what the renderer is sent for one scope, planned from the
//! buffer's state in O(1) under the scope lock and rendered from a copy of its
//! ring off-lock (see `render.rs`).

use super::{
    AUDIO_MAX_PERIOD_MS, SCOPE_DISPLAY_POINTS, SCOPE_RAW_MAX_POINTS, SCOPE_RING_CAPACITY,
    ScopeBuffer, YIN_SLICE_LEN,
};
use modular_core::types::{OutputType, ScopeActiveMode, ScopeMode, ScopeStats};
#[cfg(test)]
use napi::bindgen_prelude::Float32Array;

/// Everything a display snapshot needs from a [`ScopeBuffer`] except its ring
/// samples. Taken under the scope lock without reading the ring.
pub(crate) struct ScopeSnapshotPlan {
    /// The ring this plan reads: [`ScopeBuffer::ring_id`].
    pub(crate) ring_id: u64,
    pub(super) active_mode: ScopeActiveMode,
    pub(super) req_window: usize,
    /// Ring sequence of the first real sample in the window.
    pub(super) start_seq: u64,
    /// Real samples in the window (at most `req_window`).
    pub(super) avail_samples: usize,
    /// Uncaptured leading samples before `start_seq`: non-zero only in `ROLL`
    /// while the ring holds fewer than `req_window` samples.
    pub(super) pad_left: usize,
    pub(super) use_envelope: bool,
    /// The live envelope follower's `(min, max)`, reported in place of the
    /// trace's when the capture is stale.
    pub(super) stale_envelope: Option<(f32, f32)>,
    /// Pitch inputs for a CV display trace, used when it swings enough.
    pub(super) pitch: Option<PitchPlan>,
    pub(super) sample_rate: f32,
    /// Every stat but the ones the trace decides.
    pub(super) stats: ScopeStats,
}

pub(super) struct PitchPlan {
    /// Ring range `(start_seq, len)` fed to YIN.
    pub(super) yin_range: Option<(u64, usize)>,
    /// Frequency from the full-rate periodic zero-crossing tracker (covers
    /// bass below YIN's `max_tau` floor).
    pub(super) fallback_hz: Option<f64>,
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
        let stale_envelope =
            (capture_is_stale && self.env_initialized).then_some((self.env_min, self.env_max));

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
                        .completed_capture
                        .filter(|&c| self.capture_valid(c))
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
            let recent_cutoff = ((AUDIO_MAX_PERIOD_MS / 1000.0) * self.sample_rate) as u32;
            PitchPlan {
                yin_range: (len >= 64).then_some((slice_start, len)),
                fallback_hz: (self.audio_streak >= 3
                    && self.samples_since_crossing <= recent_cutoff)
                    .then(|| self.periodic_median_period_samples())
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
