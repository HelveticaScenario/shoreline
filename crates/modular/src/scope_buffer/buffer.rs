//! Buffer construction, timebase and transport updates, history transfer and
//! ring slice helpers.

use super::analysis::SignalAnalysis;
use super::trigger::ScanJob;
use super::{
    DEFAULT_CV_TIMEBASE_MS, MusicalDivision, SCOPE_RING_CAPACITY, SCOPE_RING_MASK, ScopeBuffer,
};
use modular_core::bounds::Bounds;
use modular_core::types::{OutputType, ScopeMode};
use std::sync::atomic::{AtomicU64, Ordering};

fn next_ring_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn compute_window_samples(ms: f32, sample_rate: f32) -> usize {
    let raw = ((ms / 1000.0) * sample_rate).round() as usize;
    raw.clamp(16, SCOPE_RING_CAPACITY)
}

impl ScopeBuffer {
    #[cfg(test)]
    pub(crate) fn new_with_options(
        ms_per_frame: u32,
        trigger: Option<(i32, ScopeMode)>,
        timebase_division: Option<&str>,
        output_type: OutputType,
        sample_rate: f32,
    ) -> Self {
        Self::new_with_ring(
            ms_per_frame,
            trigger,
            timebase_division,
            output_type,
            sample_rate,
            vec![0.0; SCOPE_RING_CAPACITY].into_boxed_slice(),
        )
    }

    pub(crate) fn new_with_ring(
        ms_per_frame: u32,
        trigger: Option<(i32, ScopeMode)>,
        timebase_division: Option<&str>,
        output_type: OutputType,
        sample_rate: f32,
        ring: Box<[f32]>,
    ) -> Self {
        debug_assert_eq!(ring.len(), SCOPE_RING_CAPACITY);
        let sr = if sample_rate.is_finite() && sample_rate > 0.0 {
            sample_rate
        } else {
            48_000.0
        };
        let (trigger_level, trigger_mode) = match trigger {
            Some((mv, mode)) => (mv as f32 / 1000.0, Some(mode)),
            None => (0.0, None),
        };
        let default_bpm = 120.0f32;
        let default_beats_per_bar = 4u32;
        let (current_ms, musical_division) =
            match timebase_division.and_then(MusicalDivision::parse) {
                Some(div) => (
                    div.duration_ms(default_bpm, default_beats_per_bar),
                    Some(div),
                ),
                None if ms_per_frame == 0 => {
                    if matches!(output_type, OutputType::Gate | OutputType::Trig) {
                        (
                            MusicalDivision::Bar.duration_ms(default_bpm, default_beats_per_bar),
                            Some(MusicalDivision::Bar),
                        )
                    } else {
                        (DEFAULT_CV_TIMEBASE_MS, None)
                    }
                }
                None => ((ms_per_frame as f32).clamp(0.5, 10_000.0), None),
            };
        let window_samples = compute_window_samples(current_ms, sr);

        Self {
            sample_rate: sr,
            ring,
            ring_id: next_ring_id(),
            total_written: 0,
            continuous_start: 0,
            window_samples,
            trigger_mode,
            trigger_level,
            trigger_high: true,
            pending_trigger: None,
            completed_capture: None,
            awaiting_seed: true,
            prev_value: 0.0,
            frozen: false,
            output_type,
            bounds: None,
            bpm: default_bpm,
            beats_per_bar: default_beats_per_bar,
            analysis: SignalAnalysis::new(sr),
            single_armed: matches!(trigger_mode, Some(ScopeMode::Single)),
            samples_since_capture: u32::MAX / 2,
            is_trigger_follower: false,
            current_ms,
            musical_division,
            raw_full_rate: false,
            push_mark: 0,
            carried: false,
        }
    }

    pub(crate) fn set_raw_full_rate(&mut self, raw: bool) {
        self.raw_full_rate = raw;
    }

    /// Set whether this lane follows a group master. Returns whether a
    /// follower became a lead lane, whose trigger then re-arms from high so it
    /// fires only after the signal falls below the hysteresis band.
    pub(crate) fn set_trigger_follower(&mut self, is_follower: bool) -> bool {
        let promoted = self.is_trigger_follower && !is_follower;
        self.is_trigger_follower = is_follower;
        if promoted {
            self.trigger_high = true;
        }
        promoted
    }

    pub(super) fn clear_ring(&mut self) {
        self.ring_id = next_ring_id();
        self.total_written = 0;
        self.continuous_start = 0;
        self.awaiting_seed = true;
    }

    #[cfg(test)]
    pub(crate) fn is_recording(&self) -> bool {
        self.trigger_mode.is_some() && self.pending_trigger.is_some()
    }

    /// Update the live transport tempo (called on the audio thread per block).
    /// When the scope is pinned to a musical division (`1 beat` or `1 bar`),
    /// updates the window duration in O(1) without scanning the ring.
    pub(crate) fn set_transport(&mut self, bpm: f32, beats_per_bar: u32) {
        let bpm = bpm.clamp(20.0, 400.0);
        let beats_per_bar = beats_per_bar.clamp(1, 32);
        self.bpm = bpm;
        self.beats_per_bar = beats_per_bar;
        if let Some(div) = self.musical_division {
            let target_ms = div.duration_ms(bpm, beats_per_bar);
            if (target_ms - self.current_ms).abs() > 1.0 {
                self.apply_timebase(target_ms, Some(div), false);
            }
        }
    }

    /// Update the settled port bounds `[lo, hi]` from the patch graph (audio thread, no alloc).
    pub(crate) fn set_bounds(&mut self, bounds: Bounds) {
        self.bounds = bounds.swings().then(|| (bounds.lo(), bounds.hi()));
    }

    /// Pin the timebase to an explicit fixed `ms` or musical `division`
    /// (`"beat"` or `"bar"`). Main thread only. Returns a trigger scan job if
    /// zooming out in `TRIG` mode needs a wider crossing.
    pub(crate) fn set_timebase_override(
        &mut self,
        ms: Option<f32>,
        division: Option<&str>,
    ) -> Option<ScanJob> {
        let div = division.and_then(MusicalDivision::parse);
        self.apply_timebase_choice(ms, div, !self.is_trigger_follower)
    }

    pub(super) fn apply_timebase_choice(
        &mut self,
        ms: Option<f32>,
        div: Option<MusicalDivision>,
        allow_scan: bool,
    ) -> Option<ScanJob> {
        if let Some(d) = div {
            let target_ms = d.duration_ms(self.bpm, self.beats_per_bar);
            self.apply_timebase(target_ms, Some(d), allow_scan)
        } else if let Some(fixed_ms) = ms
            && fixed_ms.is_finite()
            && fixed_ms > 0.0
        {
            self.apply_timebase(fixed_ms.clamp(0.5, 10_000.0), None, allow_scan)
        } else {
            None
        }
    }

    /// Transfer the full-rate ring history and signal-analysis state from an
    /// outgoing buffer on the same tap during a config-only patch edit (such
    /// as changing `timebase` in code). Runs on the audio thread in O(1) with
    /// zero allocation (`mem::swap` on `Box<[f32]>`).
    ///
    /// A capture carries over when the trigger mode is unchanged and either
    /// the DSL threshold is unchanged (`same_dsl_threshold`) or this buffer's
    /// threshold equals the level `prev` is live-triggering on, as when a
    /// dragged trigger line is written back to source.
    pub(crate) fn transfer_history_from(&mut self, prev: &mut Self, same_dsl_threshold: bool) {
        if (self.sample_rate - prev.sample_rate).abs() > 1.0 {
            return;
        }
        std::mem::swap(&mut self.ring, &mut prev.ring);
        std::mem::swap(&mut self.ring_id, &mut prev.ring_id);
        self.total_written = prev.total_written;
        self.continuous_start = prev.continuous_start;
        self.awaiting_seed = prev.awaiting_seed;
        self.prev_value = prev.prev_value;
        self.analysis = prev.analysis;
        self.bounds = prev.bounds;
        self.set_transport(prev.bpm, prev.beats_per_bar);

        // DSL thresholds are whole millivolts.
        let live_level_kept = (self.trigger_level - prev.trigger_level).abs() <= 0.000_5;
        if self.trigger_mode == prev.trigger_mode && (same_dsl_threshold || live_level_kept) {
            self.pending_trigger = prev.pending_trigger;
            self.completed_capture = prev.completed_capture;
            self.single_armed = prev.single_armed;
            self.frozen = prev.frozen;
            self.samples_since_capture = prev.samples_since_capture;
            self.trigger_high = prev.trigger_high;
            self.trigger_level = prev.trigger_level;
            self.maybe_complete_pending();
        } else if prev.frozen {
            // Leaving a frozen capture into a different trigger mode starts a
            // fresh buffer so old frozen samples never splice onto the new trace.
            self.clear_ring();
        }

        prev.total_written = 0;
    }

    /// Called when samples were dropped since the last push. Marks a gap in
    /// the ring and abandons any in-progress triggered capture so a gap never
    /// splices two stretches of signal into one trace. Any already-completed
    /// capture before the gap stays valid up to `total_written`.
    pub(crate) fn resync(&mut self) {
        self.continuous_start = self.total_written;
        if let Some(cap) = self.completed_capture.as_mut()
            && cap.valid_end.is_none()
        {
            cap.valid_end = Some(self.total_written);
        }
        if self.trigger_mode.is_some() {
            self.pending_trigger = None;
            self.trigger_high = true;
            self.awaiting_seed = true;
        }
    }

    #[inline]
    pub(super) fn capture_target_samples(&self) -> u64 {
        self.window_samples as u64
    }

    pub(super) fn apply_timebase(
        &mut self,
        ms: f32,
        division: Option<MusicalDivision>,
        allow_ring_scan: bool,
    ) -> Option<ScanJob> {
        self.window_samples = compute_window_samples(ms, self.sample_rate);
        self.current_ms = ms;
        self.musical_division = division;
        // Full-rate ring keeps its entire history intact — no reset needed.
        // If an in-progress capture already has enough samples for the shorter
        // window, promote it immediately.
        self.maybe_complete_pending();
        // When zooming OUT in continuous trigger mode on the main thread
        // (including while paused), look back in the ring for an earlier rising
        // crossing that spans more of the wider window.
        if allow_ring_scan && self.trigger_mode == Some(ScopeMode::Trig) {
            let target = self.capture_target_samples() as usize;
            let cur_avail = self
                .completed_capture
                .filter(|&c| self.capture_valid(c))
                .map(|c| self.capture_available_samples(c))
                .unwrap_or(0);
            if cur_avail < target {
                return Some(self.scan_job(true));
            }
        }
        None
    }

    #[inline]
    pub(super) fn append_sample(&mut self, value: f32) -> u64 {
        let seq = self.total_written;
        self.ring[(seq as usize) & SCOPE_RING_MASK] = value;
        self.total_written = seq + 1;
        seq
    }
}

/// Zero-allocation pair of contiguous slices covering `len` samples starting
/// at `start_seq` inside a full-rate `ring` (or a copy of one).
#[inline]
pub(super) fn ring_slices(ring: &[f32], start_seq: u64, len: usize) -> (&[f32], &[f32]) {
    let n = len.min(SCOPE_RING_CAPACITY);
    let start_idx = (start_seq as usize) & SCOPE_RING_MASK;
    let first = n.min(SCOPE_RING_CAPACITY - start_idx);
    (&ring[start_idx..start_idx + first], &ring[..n - first])
}

/// Copy `dst.len()` contiguous full-rate samples from `ring` starting at `start_seq`.
#[inline]
pub(super) fn copy_ring_into(ring: &[f32], start_seq: u64, dst: &mut [f32]) {
    let (a, b) = ring_slices(ring, start_seq, dst.len());
    dst[..a.len()].copy_from_slice(a);
    dst[a.len()..a.len() + b.len()].copy_from_slice(b);
}

/// `(min, max)` of the finite samples in `samples`, or `None` when none are.
pub(super) fn finite_range_opt(samples: &[f32]) -> Option<(f32, f32)> {
    let mut lo = f32::MAX;
    let mut hi = f32::MIN;
    for &v in samples {
        if v.is_finite() {
            lo = lo.min(v);
            hi = hi.max(v);
        }
    }
    (lo <= hi).then_some((lo, hi))
}
