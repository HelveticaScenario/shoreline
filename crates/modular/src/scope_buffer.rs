//! Lock-free audio-thread scope capture backed by a full-rate power-of-two ring
//! buffer (262,144 samples = 1 MiB per scoped lane, ~5.46 s at 48 kHz).
//!
//! The audio thread only appends raw full-rate samples and tracks trigger edges;
//! display downsampling (exact min/max envelopes), statistics, and full-rate
//! YIN pitch estimation happen on demand during `get_scopes()` reads on the
//! main thread. Timebase changes and `SINGLE`/`HELD` zoom re-slice already-captured
//! full-rate history immediately without clearing or reallocating.

use modular_core::bounds::Bounds;
use modular_core::dsp::utils::SchmittTrigger;
use modular_core::types::{
    OutputType, ScopeActiveMode, ScopeBufferKey, ScopeMode, ScopeStats, ScopeTimebaseResult,
};
use napi::bindgen_prelude::Float32Array;
use std::collections::HashMap;

/// Full-rate ring buffer capacity per scoped lane: 262,144 `f32` samples = 1 MiB.
/// Covers 5.46 s at 48 kHz (a full 4/4 bar down to 44 BPM) or 2.73 s at 96 kHz.
pub(crate) const SCOPE_RING_CAPACITY: usize = 1 << 18;
const SCOPE_RING_MASK: usize = SCOPE_RING_CAPACITY - 1;

/// Maximum waveform/envelope columns emitted per frame to the renderer.
pub(crate) const SCOPE_DISPLAY_POINTS: usize = 1024;

/// Number of full-rate samples copied out for main-thread YIN pitch estimation
/// (outside the scope lock). 1536 samples with `max_tau = 512` and
/// `window = 512` correlates full periods down to ~94 Hz at 48 kHz with minimal
/// phase-position jitter.
const YIN_SLICE_LEN: usize = 1536;

/// Default fixed timebase (ms) for CV scopes when no `timebase` is specified.
const DEFAULT_CV_TIMEBASE_MS: f32 = 500.0;

/// Fallback audio-rate timebase (ms) chosen by one-shot `Fit` on aperiodic
/// audio signals such as noise.
const AUTO_APERIODIC_AUDIO_MS: f32 = 20.0;

/// Audio-rate `1-2-5` timebase steps (ms) used by one-shot auto-timebase fit.
const AUDIO_TIMEBASE_STEPS_MS: &[f32] = &[1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0];

/// Minimum peak-to-peak swing (V) to treat a signal as active for triggering
/// and frequency tracking.
const MIN_ACTIVE_SPAN: f32 = 0.02;

/// Target number of fundamental cycles framed across the canvas in audio mode.
const TARGET_AUDIO_CYCLES: f32 = 3.0;

/// Maximum period (ms) treated as audio-rate periodic (~18 Hz) for one-shot
/// auto-timebase and fallback pitch tracking.
const AUDIO_MAX_PERIOD_MS: f32 = 55.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MusicalDivision {
    None,
    Beat,
    Bar,
}

/// Recommended timebase and acquisition style computed on demand for one lane,
/// used by one-shot group `AUTO`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum SharedTimebaseTarget {
    /// Periodic audio-rate signal: use `TRIG` at the given window (ms).
    AudioPeriodic(f32),
    /// Aperiodic audio-rate signal (e.g. noise): use `ROLL` at the given window (ms).
    AudioAperiodic(f32),
    /// Slow CV, gate, trigger, or DC/silence: use `ROLL` at a musical division.
    Slow(MusicalDivision, f32),
}

/// Sample-exact trigger state emitted by a scope group's master lane so
/// follower lanes stay phase-aligned down to the sub-sample trigger offset.
#[derive(Clone, Copy)]
pub(crate) enum MasterStep {
    Waiting,
    Triggered { trigger_offset: f32 },
    Recording,
    Rolling,
    Frozen,
}

/// Location of a triggered capture inside the full-rate ring.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct TriggerCapture {
    /// Monotonic sequence index of sample 0 (the first sample after the rising
    /// crossing). Lives at `ring[(start_seq as usize) & SCOPE_RING_MASK]`.
    pub(crate) start_seq: u64,
    /// Sub-sample trigger crossing offset before sample 0, in `[0.0, 1.0)`.
    pub(crate) offset: f32,
    /// Exclusive end sequence when a subsequent gap (`resync`) or freeze ended
    /// continuity after this capture; `None` means continuous up to `total_written`.
    pub(crate) valid_end: Option<u64>,
}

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

impl MusicalDivision {
    fn label(self) -> Option<String> {
        match self {
            MusicalDivision::None => None,
            MusicalDivision::Beat => Some("1 beat".to_string()),
            MusicalDivision::Bar => Some("1 bar".to_string()),
        }
    }

    fn as_str(self) -> Option<&'static str> {
        match self {
            MusicalDivision::None => None,
            MusicalDivision::Beat => Some("beat"),
            MusicalDivision::Bar => Some("bar"),
        }
    }
}

fn compute_window_samples(ms: f32, sample_rate: f32) -> usize {
    let raw = ((ms / 1000.0) * sample_rate).round() as usize;
    raw.max(16)
}

fn snap_audio_step(target_ms: f32) -> f32 {
    let clamped = target_ms.clamp(
        AUDIO_TIMEBASE_STEPS_MS[0],
        AUDIO_TIMEBASE_STEPS_MS[AUDIO_TIMEBASE_STEPS_MS.len() - 1],
    );
    let mut best = AUDIO_TIMEBASE_STEPS_MS[0];
    let mut best_ratio = f32::INFINITY;
    for &step in AUDIO_TIMEBASE_STEPS_MS {
        let ratio = (clamped / step).max(step / clamped);
        if ratio < best_ratio {
            best_ratio = ratio;
            best = step;
        }
    }
    best
}

fn median_of(slice: &[f32]) -> f32 {
    let mut tmp = [0.0f32; 8];
    let n = slice.len().min(tmp.len());
    if n == 0 {
        return 0.0;
    }
    tmp[..n].copy_from_slice(&slice[..n]);
    // Insertion sort on <= 8 elements: no alloc, predictable latency.
    for i in 1..n {
        let key = tmp[i];
        let mut j = i;
        while j > 0 && tmp[j - 1] > key {
            tmp[j] = tmp[j - 1];
            j -= 1;
        }
        tmp[j] = key;
    }
    if n % 2 == 1 {
        tmp[n / 2]
    } else {
        0.5 * (tmp[n / 2 - 1] + tmp[n / 2])
    }
}

/// Estimate fundamental frequency (Hz) via YIN CMNDF on a contiguous full-rate
/// slice. Runs on the main thread during `get_scopes()`, never on the audio
/// thread.
fn estimate_hz_yin(samples: &[f32], sample_rate: f32) -> Option<f64> {
    let n = samples.len();
    if n < 32 || sample_rate <= 0.0 {
        return None;
    }
    let max_tau = (n / 2).min(512);
    let window = (n - max_tau).min(512);
    if max_tau < 4 || window < 16 {
        return None;
    }

    // Remove DC offset so unipolar waves correlate cleanly.
    let mean = samples.iter().copied().sum::<f32>() / n as f32;
    let mut energy = 0.0f32;
    for &s in &samples[..window] {
        let d = s - mean;
        energy += d * d;
    }
    if energy < 1e-6 {
        return None;
    }

    let mut cmndf = [1.0f32; 513];
    let mut running_sum = 0.0f32;
    for tau in 1..max_tau {
        let mut d = 0.0f32;
        for j in 0..window {
            let delta = (samples[j] - mean) - (samples[j + tau] - mean);
            d += delta * delta;
        }
        running_sum += d;
        cmndf[tau] = if running_sum > 0.0 {
            d * (tau as f32) / running_sum
        } else {
            1.0
        };
    }

    // First local minimum below the YIN threshold gives the fundamental rather
    // than a subharmonic.
    const THRESHOLD: f32 = 0.15;
    let mut best_tau = None;
    let mut tau = 2;
    while tau + 1 < max_tau {
        if cmndf[tau] < THRESHOLD {
            while tau + 1 < max_tau && cmndf[tau + 1] < cmndf[tau] {
                tau += 1;
            }
            best_tau = Some(tau);
            break;
        }
        tau += 1;
    }

    let tau = best_tau?;
    // Parabolic interpolation around `tau` for sub-sample precision.
    let refined_tau = if tau > 1 && tau + 1 < max_tau {
        let y0 = cmndf[tau - 1];
        let y1 = cmndf[tau];
        let y2 = cmndf[tau + 1];
        let denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if denom.abs() > 1e-9 {
            tau as f64 + ((y0 - y2) as f64) / (denom as f64)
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

pub(crate) struct ScopeBuffer {
    sample_rate: f32,
    /// Full-rate ring buffer (`SCOPE_RING_CAPACITY` samples = 1 MiB), heap-allocated
    /// once on the main thread and swapped O(1) across patch updates.
    pub(crate) ring: Box<[f32]>,
    /// Monotonic count of samples written into `ring`. Sample `s` lives at
    /// `ring[(s as usize) & SCOPE_RING_MASK]`.
    pub(crate) total_written: u64,
    /// Earliest sequence number in `ring` with no sample gap before `total_written`.
    pub(crate) continuous_start: u64,
    /// Number of full-rate samples spanning the active timebase window.
    window_samples: usize,
    trigger_threshold: Option<(f32, ScopeMode)>,
    trigger: SchmittTrigger,
    /// In-progress triggered capture waiting for `window_samples` samples.
    pub(crate) pending_trigger: Option<TriggerCapture>,
    /// Most recent completed triggered capture inside `ring`.
    pub(crate) completed_capture: Option<TriggerCapture>,
    /// Set when there is no previous sample to compare against (a new buffer,
    /// or after a gap): the next sample only seeds the trigger state, since an
    /// edge against missing history is not a crossing.
    pub(crate) awaiting_seed: bool,
    /// The sample pushed before the current one, to locate trigger crossings
    /// between samples.
    pub(crate) prev_value: f32,
    /// True once a held `Single` capture has filled the full 1 MiB post-trigger
    /// ring so `completed_capture.start_seq` is never overwritten.
    pub(crate) frozen: bool,

    // ── Trigger, envelope & signal-metadata state ────────────────────────────
    output_type: OutputType,
    /// Settled port bounds `[lo, hi]` from the running patch, when swinging.
    bounds: Option<(f32, f32)>,
    /// Current transport tempo for musical timebases.
    bpm: f32,
    beats_per_bar: u32,
    /// Live envelope follower for activity detection and waiting-state stats.
    env_initialized: bool,
    env_min: f32,
    env_max: f32,
    env_release_coeff: f32,
    /// Analysis Schmitt trigger state for period tracking (runs independently of capture).
    analysis_high: bool,
    samples_since_crossing: u32,
    recent_intervals: [f32; 8],
    interval_write: usize,
    interval_count: usize,
    /// Consecutive audio-rate crossings (`<= AUDIO_MAX_PERIOD_MS`).
    audio_streak: u32,
    /// Trigger runtime state.
    active_trigger_level: f32,
    auto_trigger_high: bool,
    /// True while a single-shot (`ScopeMode::Single`) capture is armed to fire.
    single_armed: bool,
    /// Samples elapsed since the last completed triggered capture.
    samples_since_capture: u32,
    /// True while this buffer is driven as a phase-synced follower of another lane.
    is_trigger_follower: bool,
    /// Active displayed timebase (ms) and musical division, changed only by
    /// explicit user selection or one-shot `auto_fit_group_timebase`.
    current_ms: f32,
    musical_division: MusicalDivision,
    /// When set, tracks live BPM changes for a pinned musical division (`1 beat` / `1 bar`).
    pinned_division: Option<MusicalDivision>,
}

impl ScopeBuffer {
    #[cfg(test)]
    pub(crate) fn new(
        ms_per_frame: u32,
        trigger_threshold: Option<(i32, ScopeMode)>,
        sample_rate: f32,
    ) -> Self {
        // Legacy test helper convention: `0` requests an un-decimated 1024-sample capture (~21 ms).
        let ms = if ms_per_frame == 0 { 21 } else { ms_per_frame };
        Self::new_with_options(ms, trigger_threshold, None, OutputType::Cv, sample_rate)
    }

    pub(crate) fn new_with_options(
        ms_per_frame: u32,
        trigger_threshold: Option<(i32, ScopeMode)>,
        timebase_division: Option<&str>,
        output_type: OutputType,
        sample_rate: f32,
    ) -> Self {
        let sr = sample_rate.max(1.0);
        let trigger_f = trigger_threshold.map(|(t, mode)| ((t as f32) / 1000.0, mode));
        let thresh_val = trigger_f.map(|(t, _)| t).unwrap_or(0.0);

        let default_bpm = 120.0f32;
        let default_beats_per_bar = 4u32;
        let beat_ms = 60_000.0 / default_bpm;
        let bar_ms = beat_ms * default_beats_per_bar as f32;

        let (current_ms, musical_division, pinned_division) = match timebase_division {
            Some("beat") => (beat_ms, MusicalDivision::Beat, Some(MusicalDivision::Beat)),
            Some("bar") => (bar_ms, MusicalDivision::Bar, Some(MusicalDivision::Bar)),
            _ if ms_per_frame == 0 => {
                if matches!(output_type, OutputType::Gate | OutputType::Trig) {
                    (bar_ms, MusicalDivision::Bar, Some(MusicalDivision::Bar))
                } else {
                    (DEFAULT_CV_TIMEBASE_MS, MusicalDivision::None, None)
                }
            }
            _ => {
                let ms = (ms_per_frame as f32).clamp(0.5, 10_000.0);
                (ms, MusicalDivision::None, None)
            }
        };
        let window_samples = compute_window_samples(current_ms, sr);
        let env_release_coeff = 1.0 - (-1.0 / (0.5 * sr)).exp();

        Self {
            sample_rate: sr,
            ring: vec![0.0; SCOPE_RING_CAPACITY].into_boxed_slice(),
            total_written: 0,
            continuous_start: 0,
            window_samples,
            trigger_threshold: trigger_f,
            trigger: SchmittTrigger::new(thresh_val, thresh_val + 0.001),
            pending_trigger: None,
            completed_capture: None,
            awaiting_seed: true,
            prev_value: 0.0,
            frozen: false,
            output_type,
            bounds: None,
            bpm: default_bpm,
            beats_per_bar: default_beats_per_bar,
            env_initialized: false,
            env_min: 0.0,
            env_max: 0.0,
            env_release_coeff,
            analysis_high: false,
            samples_since_crossing: u32::MAX / 2,
            recent_intervals: [0.0; 8],
            interval_write: 0,
            interval_count: 0,
            audio_streak: 0,
            active_trigger_level: thresh_val,
            auto_trigger_high: true,
            single_armed: matches!(trigger_f, Some((_, ScopeMode::Single))),
            samples_since_capture: u32::MAX / 2,
            is_trigger_follower: false,
            current_ms,
            musical_division,
            pinned_division,
        }
    }

    #[cfg(test)]
    pub(crate) fn is_recording(&self) -> bool {
        match self.trigger_threshold {
            None => !self.frozen,
            Some(_) => self.pending_trigger.is_some(),
        }
    }

    pub(crate) fn set_transport(&mut self, bpm: f32, beats_per_bar: u32) {
        if bpm.is_finite() && bpm > 0.0 {
            self.bpm = bpm.clamp(20.0, 300.0);
        }
        self.beats_per_bar = beats_per_bar.clamp(1, 16);
        if let Some(div) = self.pinned_division {
            let beat_ms = 60_000.0 / self.bpm;
            let target_ms = match div {
                MusicalDivision::Beat => beat_ms,
                MusicalDivision::Bar | MusicalDivision::None => beat_ms * self.beats_per_bar as f32,
            };
            if (self.current_ms - target_ms).abs() > 1.0 {
                self.apply_timebase(target_ms, div);
            }
        }
    }

    /// Pin the timebase visually from the editor toolbar or one-shot `Fit`:
    /// - `(Some(ms), None)`: fixed frame duration in milliseconds
    /// - `(_, Some("beat" | "bar"))`: tempo-synced musical division
    pub(crate) fn set_timebase_override(&mut self, ms: Option<f32>, division: Option<&str>) {
        match division {
            Some("beat") => {
                self.pinned_division = Some(MusicalDivision::Beat);
                let beat_ms = 60_000.0 / self.bpm;
                self.apply_timebase(beat_ms, MusicalDivision::Beat);
            }
            Some("bar") => {
                self.pinned_division = Some(MusicalDivision::Bar);
                let bar_ms = (60_000.0 / self.bpm) * self.beats_per_bar as f32;
                self.apply_timebase(bar_ms, MusicalDivision::Bar);
            }
            _ => {
                if let Some(fixed_ms) = ms
                    && fixed_ms.is_finite()
                    && fixed_ms > 0.0
                {
                    self.pinned_division = None;
                    let clamped = fixed_ms.clamp(0.5, 10_000.0);
                    self.apply_timebase(clamped, MusicalDivision::None);
                }
            }
        }
    }

    /// Update the trigger threshold voltage live (e.g. while dragging the
    /// trigger line in the editor) without resetting the scope or rebuilding
    /// the patch. In continuous trigger modes, retroactively relocks on the
    /// frozen ring so threshold dragging works even while the engine is paused.
    pub(crate) fn set_trigger_threshold(&mut self, threshold_volts: f32) {
        if !threshold_volts.is_finite() {
            return;
        }
        self.active_trigger_level = threshold_volts;
        self.trigger = SchmittTrigger::new(threshold_volts, threshold_volts + 0.001);
        if let Some((_, mode)) = self.trigger_threshold {
            self.trigger_threshold = Some((threshold_volts, mode));
            match mode {
                ScopeMode::Single => {
                    if self.completed_capture.is_none() {
                        self.single_armed = true;
                    }
                }
                ScopeMode::Auto | ScopeMode::Wait | ScopeMode::Roll => {
                    if let Some(cap) = self.find_latest_trigger_in_ring(threshold_volts) {
                        self.completed_capture = Some(cap);
                        self.pending_trigger = None;
                        self.samples_since_capture = 0;
                    }
                }
            }
        }
    }

    /// Switch acquisition mode (`"roll"`, `"trig"`, `"single"`) or re-arm a
    /// single-shot capture (`"arm"`). Never switches automatically.
    pub(crate) fn set_trigger_mode(&mut self, mode: &str) {
        let was_frozen = self.frozen;
        match mode {
            "roll" => {
                self.trigger_threshold = None;
                self.pending_trigger = None;
                self.completed_capture = None;
                self.single_armed = false;
                self.frozen = false;
                if was_frozen {
                    self.continuous_start = self.total_written;
                    self.awaiting_seed = true;
                }
            }
            "trig" => {
                self.trigger_threshold = Some((self.active_trigger_level, ScopeMode::Auto));
                self.auto_trigger_high = true;
                self.single_armed = false;
                self.pending_trigger = None;
                self.frozen = false;
                if was_frozen {
                    self.continuous_start = self.total_written;
                    self.awaiting_seed = true;
                    self.completed_capture = None;
                } else {
                    self.completed_capture =
                        self.find_latest_trigger_in_ring(self.active_trigger_level);
                    if self.completed_capture.is_some() {
                        self.samples_since_capture = 0;
                    }
                }
            }
            "single" | "arm" => {
                self.trigger_threshold = Some((self.active_trigger_level, ScopeMode::Single));
                self.auto_trigger_high = true;
                self.single_armed = true;
                self.pending_trigger = None;
                self.completed_capture = None;
                self.frozen = false;
                if was_frozen {
                    self.continuous_start = self.total_written;
                    self.awaiting_seed = true;
                }
            }
            _ => {}
        }
    }

    /// Align this buffer as a trigger follower or standalone lane against a
    /// master's ring capture so switching `Trigger` source works immediately
    /// even while paused.
    pub(crate) fn sync_trigger_role_from_ring(
        &mut self,
        master_age_and_offset: Option<(u64, f32)>,
    ) {
        match master_age_and_offset {
            Some((age_from_end, offset)) => {
                self.is_trigger_follower = true;
                if self.total_written >= age_from_end && age_from_end <= SCOPE_RING_CAPACITY as u64
                {
                    self.completed_capture = Some(TriggerCapture {
                        start_seq: self.total_written - age_from_end,
                        offset,
                        valid_end: None,
                    });
                    self.pending_trigger = None;
                    self.samples_since_capture = 0;
                }
            }
            None => {
                self.is_trigger_follower = false;
                if matches!(
                    self.trigger_threshold,
                    Some((_, ScopeMode::Auto | ScopeMode::Wait | ScopeMode::Roll))
                ) && let Some(cap) = self.find_latest_trigger_in_ring(self.active_trigger_level)
                {
                    self.completed_capture = Some(cap);
                    self.pending_trigger = None;
                    self.samples_since_capture = 0;
                }
            }
        }
    }

    /// Return `(age_from_end, trigger_offset)` of this lane's active or
    /// retroactively-found trigger crossing in the ring, used to align
    /// follower lanes when switching trigger source while paused.
    pub(crate) fn latest_trigger_age_and_offset(&mut self) -> Option<(u64, f32)> {
        self.is_trigger_follower = false;
        let cap = self
            .completed_capture
            .filter(|&c| self.capture_valid(c))
            .or_else(|| {
                let found = self.find_latest_trigger_in_ring(self.active_trigger_level)?;
                self.completed_capture = Some(found);
                self.samples_since_capture = 0;
                Some(found)
            })?;
        Some((self.total_written.saturating_sub(cap.start_seq), cap.offset))
    }

    /// Scan the full-rate ring for a rising crossing of `threshold`:
    /// 1. Prefer the most recent crossing that has a full `window_samples`
    ///    post-trigger span.
    /// 2. If the ring holds fewer than `window_samples` (or no full-window
    ///    crossing exists), return the earliest crossing in the ring so partial
    ///    data displays as much post-trigger signal as available.
    fn find_latest_trigger_in_ring(&self, threshold: f32) -> Option<TriggerCapture> {
        let available = self
            .total_written
            .saturating_sub(self.continuous_start)
            .min(SCOPE_RING_CAPACITY as u64);
        if available < 3 {
            return None;
        }
        let earliest = self.total_written - available;
        let span = (self.env_max - self.env_min).max(0.0);
        if span < MIN_ACTIVE_SPAN {
            return None;
        }
        let hyst = (span * 0.04).clamp(0.005, 0.05);
        let check_crossing = |s: u64| -> Option<TriggerCapture> {
            let cur = self.ring[(s as usize) & SCOPE_RING_MASK];
            let prev = self.ring[((s - 1) as usize) & SCOPE_RING_MASK];
            if prev <= threshold && cur > threshold {
                let mut armed = prev < threshold - hyst;
                if !armed {
                    let mut k = s - 1;
                    let floor = earliest.max(s.saturating_sub(4096));
                    while k > floor {
                        k -= 1;
                        let v = self.ring[(k as usize) & SCOPE_RING_MASK];
                        if v < threshold - hyst {
                            armed = true;
                            break;
                        }
                        if v > threshold {
                            break;
                        }
                    }
                }
                if armed {
                    let rise = cur - prev;
                    let frac = if rise > 0.0 {
                        ((threshold - prev) / rise).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    return Some(TriggerCapture {
                        start_seq: s,
                        offset: 1.0 - frac,
                        valid_end: None,
                    });
                }
            }
            None
        };

        let target = self.capture_target_samples();
        let full_start = self.total_written.saturating_sub(target);
        if full_start > earliest {
            let mut s = full_start;
            while s > earliest {
                if let Some(cap) = check_crossing(s) {
                    return Some(cap);
                }
                s -= 1;
            }
        }

        // Fall back to the earliest crossing after `full_start` (or in the
        // entire ring when `available < target`) to maximize partial coverage.
        let scan_from = full_start.max(earliest) + 1;
        for s in scan_from..self.total_written {
            if let Some(cap) = check_crossing(s) {
                return Some(cap);
            }
        }
        None
    }

    pub(crate) fn set_bounds(&mut self, bounds: Bounds) {
        self.bounds = if bounds.swings() {
            Some((bounds.lo(), bounds.hi()))
        } else {
            None
        };
    }

    /// Move full-rate ring history (and optionally the active/held trigger
    /// capture) from an outgoing buffer tapping the same signal on a patch
    /// update. Swaps the boxed ring in place with zero audio-thread allocation.
    pub(crate) fn transfer_history_from(&mut self, prev: &mut ScopeBuffer, preserve_capture: bool) {
        if prev.total_written == 0 {
            return;
        }
        std::mem::swap(&mut self.ring, &mut prev.ring);
        self.total_written = prev.total_written;
        self.continuous_start = prev.continuous_start;
        self.prev_value = prev.prev_value;
        self.awaiting_seed = prev.awaiting_seed;
        self.env_initialized = prev.env_initialized;
        self.env_min = prev.env_min;
        self.env_max = prev.env_max;
        self.analysis_high = prev.analysis_high;
        self.samples_since_crossing = prev.samples_since_crossing;
        self.recent_intervals = prev.recent_intervals;
        self.interval_write = prev.interval_write;
        self.interval_count = prev.interval_count;
        self.audio_streak = prev.audio_streak;
        self.bounds = prev.bounds;
        self.set_transport(prev.bpm, prev.beats_per_bar);

        if preserve_capture {
            self.pending_trigger = prev.pending_trigger;
            self.completed_capture = prev.completed_capture;
            self.single_armed = prev.single_armed;
            self.frozen = prev.frozen;
            self.samples_since_capture = prev.samples_since_capture;
            self.auto_trigger_high = prev.auto_trigger_high;
            self.active_trigger_level = prev.active_trigger_level;
            self.maybe_complete_pending();
        } else if prev.frozen {
            // Leaving a frozen capture into a different trigger mode starts a
            // fresh continuous segment.
            self.continuous_start = self.total_written;
            self.awaiting_seed = true;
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
        if self.trigger_threshold.is_some() {
            self.pending_trigger = None;
            self.trigger.reset();
            self.auto_trigger_high = true;
            self.awaiting_seed = true;
        }
    }

    #[inline]
    fn update_analysis(&mut self, value: f32) {
        if !self.env_initialized {
            self.env_min = value;
            self.env_max = value;
            self.env_initialized = true;
        } else {
            if value > self.env_max {
                self.env_max = value;
            } else {
                self.env_max += self.env_release_coeff * (value - self.env_max);
            }
            if value < self.env_min {
                self.env_min = value;
            } else {
                self.env_min += self.env_release_coeff * (value - self.env_min);
            }
        }

        let span = (self.env_max - self.env_min).max(0.0);
        let mid = 0.5 * (self.env_min + self.env_max);
        let hyst = (span * 0.12).max(0.005);

        self.samples_since_crossing = self.samples_since_crossing.saturating_add(1);
        let audio_gap_samples = ((AUDIO_MAX_PERIOD_MS / 1000.0) * self.sample_rate) as u32;
        if self.samples_since_crossing > audio_gap_samples {
            self.audio_streak = 0;
        }
        if !self.analysis_high && value > mid + hyst {
            self.analysis_high = true;
            if span >= MIN_ACTIVE_SPAN && self.samples_since_crossing > 1 {
                let interval = self.samples_since_crossing as f32;
                let interval_ms = (interval / self.sample_rate) * 1000.0;
                if interval_ms <= AUDIO_MAX_PERIOD_MS {
                    if self.audio_streak == 0 {
                        self.interval_count = 0;
                        self.interval_write = 0;
                    }
                    self.audio_streak = self.audio_streak.saturating_add(1);
                } else {
                    self.audio_streak = 0;
                    if self.interval_count > 0 {
                        let prev_med = median_of(&self.recent_intervals[..self.interval_count]);
                        if (prev_med / self.sample_rate) * 1000.0 <= AUDIO_MAX_PERIOD_MS {
                            self.interval_count = 0;
                            self.interval_write = 0;
                        }
                    }
                }
                self.recent_intervals[self.interval_write % self.recent_intervals.len()] = interval;
                self.interval_write = self.interval_write.wrapping_add(1);
                if self.interval_count < self.recent_intervals.len() {
                    self.interval_count += 1;
                }
            }
            self.samples_since_crossing = 0;
        } else if self.analysis_high && value < mid - hyst {
            self.analysis_high = false;
        }
    }

    fn median_period_samples(&self) -> Option<f32> {
        if self.interval_count < 3 {
            return None;
        }
        let med = median_of(&self.recent_intervals[..self.interval_count]);
        (med.is_finite() && med >= 2.0).then_some(med)
    }

    /// Median period in samples only when recent crossing intervals are
    /// consistent (low jitter), rejecting aperiodic signals such as noise.
    fn periodic_median_period_samples(&self) -> Option<f32> {
        let med = self.median_period_samples()?;
        let n = self.interval_count;
        if med < 24.0 {
            if n < self.recent_intervals.len() {
                return None;
            }
            let mut lo = f32::MAX;
            let mut hi = f32::MIN;
            for &iv in &self.recent_intervals[..n] {
                lo = lo.min(iv);
                hi = hi.max(iv);
            }
            return (hi - lo <= 1.5).then_some(med);
        }
        let tolerance = (med * 0.06).max(1.0);
        let consistent = self.recent_intervals[..n]
            .iter()
            .filter(|&&iv| (iv - med).abs() <= tolerance)
            .count();
        (consistent + 1 >= n).then_some(med)
    }

    fn last_interval_ms(&self) -> Option<f32> {
        if self.interval_count == 0 {
            return None;
        }
        let idx = self.interval_write.wrapping_sub(1) % self.recent_intervals.len();
        let samples = self.recent_intervals[idx];
        (samples.is_finite() && samples >= 2.0).then_some((samples / self.sample_rate) * 1000.0)
    }

    /// Compute the recommended fixed or musical timebase for this lane right now
    /// (invoked on demand when the user clicks the one-shot `Fit` button).
    pub(crate) fn recommended_timebase(&self) -> SharedTimebaseTarget {
        let beat_ms = 60_000.0 / self.bpm;
        let bar_ms = beat_ms * self.beats_per_bar as f32;
        let span = (self.env_max - self.env_min).max(0.0);
        let med_ms = self
            .median_period_samples()
            .map(|p| (p / self.sample_rate) * 1000.0);

        if matches!(self.output_type, OutputType::Gate | OutputType::Trig) {
            return match med_ms {
                Some(p) if span >= MIN_ACTIVE_SPAN && p < beat_ms * 0.25 => {
                    SharedTimebaseTarget::Slow(MusicalDivision::Beat, beat_ms)
                }
                _ => SharedTimebaseTarget::Slow(MusicalDivision::Bar, bar_ms),
            };
        }

        let recent_cutoff = ((AUDIO_MAX_PERIOD_MS / 1000.0) * self.sample_rate) as u32;
        let is_audio_rate = span >= MIN_ACTIVE_SPAN
            && self.audio_streak >= 2
            && self.samples_since_crossing <= recent_cutoff
            && med_ms.is_some_and(|p| (0.05..=AUDIO_MAX_PERIOD_MS).contains(&p));

        if is_audio_rate {
            // Prefer YIN over the latest full-rate ring slice so wavefolded /
            // detuned / harmonic-rich audio signals aren't misclassified as
            // aperiodic noise by zero-crossing jitter, while still falling back
            // to the low-jitter crossing tracker for bass below YIN's floor.
            let yin_period_ms = self.estimate_recent_yin_hz().map(|hz| 1000.0 / hz as f32);
            let crossing_period_ms = self
                .periodic_median_period_samples()
                .map(|p| (p / self.sample_rate) * 1000.0);
            if let Some(period_ms) = yin_period_ms.or(crossing_period_ms)
                && (0.05..=AUDIO_MAX_PERIOD_MS).contains(&period_ms)
            {
                let target_ms = (period_ms * TARGET_AUDIO_CYCLES).clamp(
                    AUDIO_TIMEBASE_STEPS_MS[0],
                    AUDIO_TIMEBASE_STEPS_MS[AUDIO_TIMEBASE_STEPS_MS.len() - 1],
                );
                return SharedTimebaseTarget::AudioPeriodic(snap_audio_step(target_ms));
            }
            return SharedTimebaseTarget::AudioAperiodic(AUTO_APERIODIC_AUDIO_MS);
        }

        let last_ms = self.last_interval_ms();
        let effective_slow_ms = med_ms.map(|m| m.max(last_ms.unwrap_or(0.0))).or(last_ms);
        let elapsed_ms = (self.samples_since_crossing as f32 / self.sample_rate) * 1000.0;
        match effective_slow_ms {
            Some(p)
                if span >= MIN_ACTIVE_SPAN && elapsed_ms < beat_ms * 0.75 && p < beat_ms * 0.75 =>
            {
                SharedTimebaseTarget::Slow(MusicalDivision::Beat, beat_ms)
            }
            _ => SharedTimebaseTarget::Slow(MusicalDivision::Bar, bar_ms),
        }
    }

    #[inline]
    fn capture_target_samples(&self) -> u64 {
        self.window_samples.min(SCOPE_RING_CAPACITY) as u64
    }

    fn apply_timebase(&mut self, ms: f32, division: MusicalDivision) {
        self.window_samples = compute_window_samples(ms, self.sample_rate);
        self.current_ms = ms;
        self.musical_division = division;
        // Full-rate ring keeps its entire history intact — no reset needed.
        // If an in-progress capture already has enough samples for the shorter
        // window, promote it immediately.
        let target = self.capture_target_samples();
        if let Some(pending) = self.pending_trigger
            && self.total_written.saturating_sub(pending.start_seq) >= target
        {
            self.completed_capture = Some(pending);
            self.pending_trigger = None;
            self.samples_since_capture = 0;
            if matches!(self.trigger_threshold, Some((_, ScopeMode::Single))) {
                self.single_armed = false;
            }
        }
        // When zooming OUT in continuous trigger mode (including while paused),
        // look back in the ring for an earlier rising crossing that spans more
        // of the wider window so the waveform fills as much as the ring holds.
        if matches!(
            self.trigger_threshold,
            Some((_, ScopeMode::Auto | ScopeMode::Wait | ScopeMode::Roll))
        ) {
            let cur_avail = self
                .completed_capture
                .filter(|&c| self.capture_valid(c))
                .map(|c| self.capture_available_samples(c))
                .unwrap_or(0);
            if cur_avail < target as usize
                && let Some(cap) = self.find_latest_trigger_in_ring(self.active_trigger_level)
                && self.capture_available_samples(cap) > cur_avail
            {
                self.completed_capture = Some(cap);
                self.samples_since_capture = 0;
            }
        }
    }

    #[inline]
    fn append_sample(&mut self, value: f32) -> u64 {
        let seq = self.total_written;
        self.ring[(seq as usize) & SCOPE_RING_MASK] = value;
        self.total_written = seq + 1;
        seq
    }

    #[inline]
    fn check_single_ring_full(&mut self) {
        if matches!(self.trigger_threshold, Some((_, ScopeMode::Single)))
            && !self.single_armed
            && let Some(cap) = self.completed_capture
            && self.total_written.saturating_sub(cap.start_seq) >= SCOPE_RING_CAPACITY as u64
        {
            self.frozen = true;
        }
    }

    #[inline]
    fn maybe_complete_pending(&mut self) {
        let target = self.capture_target_samples();
        if let Some(pending) = self.pending_trigger
            && self.total_written.saturating_sub(pending.start_seq) >= target
        {
            self.completed_capture = Some(pending);
            self.pending_trigger = None;
            self.samples_since_capture = 0;
            if matches!(self.trigger_threshold, Some((_, ScopeMode::Single))) {
                self.single_armed = false;
                self.check_single_ring_full();
            }
        }
    }

    pub(crate) fn push(&mut self, value: f32) {
        let _ = self.push_as_master(value);
    }

    /// Push one sample and report the sample-exact trigger/capture step so
    /// phase-aligned follower lanes in the same scope group can mirror it.
    pub(crate) fn push_as_master(&mut self, value: f32) -> MasterStep {
        self.is_trigger_follower = false;
        if self.frozen {
            return MasterStep::Frozen;
        }

        // If held in `Single`, keep filling the post-trigger deep ring up to
        // `SCOPE_RING_CAPACITY` so zooming out later reveals the rest of the
        // bar, then freeze before `completed_capture.start_seq` could ever be
        // overwritten.
        let held_single = matches!(self.trigger_threshold, Some((_, ScopeMode::Single)))
            && !self.single_armed
            && self.completed_capture.is_some();
        if held_single {
            self.append_sample(value);
            self.prev_value = value;
            self.check_single_ring_full();
            return if self.frozen {
                MasterStep::Frozen
            } else {
                MasterStep::Waiting
            };
        }

        self.samples_since_capture = self.samples_since_capture.saturating_add(1);
        self.update_analysis(value);
        let seq = self.append_sample(value);

        let mut triggered_offset: Option<f32> = None;
        match self.trigger_threshold {
            None => {
                self.trigger.reset();
                self.pending_trigger = None;
            }
            Some((threshold, ScopeMode::Wait | ScopeMode::Roll)) => {
                let edge = self.trigger.process(value);
                let seeding = std::mem::take(&mut self.awaiting_seed);
                if edge && !seeding && self.pending_trigger.is_none() {
                    self.trigger.reset();
                    let rise = value - self.prev_value;
                    let frac = if rise > 0.0 {
                        ((threshold - self.prev_value) / rise).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    let off = 1.0 - frac;
                    self.pending_trigger = Some(TriggerCapture {
                        start_seq: seq,
                        offset: off,
                        valid_end: None,
                    });
                    triggered_offset = Some(off);
                }
            }
            Some((_, mode @ (ScopeMode::Auto | ScopeMode::Single))) => {
                let seeding = std::mem::take(&mut self.awaiting_seed);
                let span = (self.env_max - self.env_min).max(0.0);
                let threshold = self.active_trigger_level;
                let hyst = (span * 0.04).clamp(0.005, 0.05);

                // Hysteresis arms below `threshold - hyst`, then fires on the
                // exact rising crossing of `threshold` so sample 0 aligns
                // directly with the trigger line.
                let mut edge = false;
                if self.auto_trigger_high {
                    if value < threshold - hyst {
                        self.auto_trigger_high = false;
                    }
                } else if self.prev_value <= threshold && value > threshold {
                    self.auto_trigger_high = true;
                    edge = true;
                }

                let armed = mode != ScopeMode::Single || self.single_armed;
                if armed
                    && self.pending_trigger.is_none()
                    && edge
                    && !seeding
                    && span >= MIN_ACTIVE_SPAN
                {
                    let rise = value - self.prev_value;
                    let frac = if rise > 0.0 {
                        ((threshold - self.prev_value) / rise).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    let off = 1.0 - frac;
                    self.pending_trigger = Some(TriggerCapture {
                        start_seq: seq,
                        offset: off,
                        valid_end: None,
                    });
                    triggered_offset = Some(off);
                }
            }
        }
        self.prev_value = value;

        let step = if let Some(trigger_offset) = triggered_offset {
            MasterStep::Triggered { trigger_offset }
        } else if self.trigger_threshold.is_none() {
            MasterStep::Rolling
        } else if self.pending_trigger.is_some() {
            MasterStep::Recording
        } else {
            MasterStep::Waiting
        };

        self.maybe_complete_pending();
        step
    }

    /// Push one sample as a phase-aligned follower of a scope group's master
    /// lane: triggers, records, completes, and freezes in lockstep with the
    /// master down to the sub-sample trigger offset.
    pub(crate) fn push_as_follower(&mut self, value: f32, step: MasterStep) {
        self.is_trigger_follower = true;
        if matches!(step, MasterStep::Frozen) || self.frozen {
            self.frozen = true;
            return;
        }

        let held_single = matches!(self.trigger_threshold, Some((_, ScopeMode::Single)))
            && !self.single_armed
            && self.completed_capture.is_some();
        if held_single {
            self.append_sample(value);
            self.prev_value = value;
            self.check_single_ring_full();
            return;
        }

        self.samples_since_capture = self.samples_since_capture.saturating_add(1);
        self.update_analysis(value);
        let seq = self.append_sample(value);

        match step {
            MasterStep::Rolling => {
                self.pending_trigger = None;
            }
            MasterStep::Triggered { trigger_offset } => {
                self.pending_trigger = Some(TriggerCapture {
                    start_seq: seq,
                    offset: trigger_offset,
                    valid_end: None,
                });
            }
            MasterStep::Recording => {}
            MasterStep::Waiting => {
                self.pending_trigger = None;
            }
            MasterStep::Frozen => {
                self.frozen = true;
                return;
            }
        }
        self.prev_value = value;
        self.maybe_complete_pending();
    }

    /// Push slots `range` of a tap in order; equivalent to calling `push` on
    /// each. A free-running rolling scope keeps its sequence cursor in a local
    /// across the block.
    pub(crate) fn push_block(
        &mut self,
        range: std::ops::Range<usize>,
        sample: impl Fn(usize) -> f32,
    ) {
        if self.frozen {
            return;
        }
        if self.trigger_threshold.is_some() {
            for i in range {
                self.push(sample(i));
            }
            return;
        }
        if range.is_empty() {
            return;
        }
        self.is_trigger_follower = false;
        self.trigger.reset();
        self.pending_trigger = None;
        let range_end = range.end;
        let mut seq = self.total_written;
        for i in range {
            let v = sample(i);
            self.samples_since_capture = self.samples_since_capture.saturating_add(1);
            self.update_analysis(v);
            self.ring[(seq as usize) & SCOPE_RING_MASK] = v;
            seq += 1;
        }
        self.total_written = seq;
        self.prev_value = sample(range_end - 1);
    }

    /// True if `cap` is still intact (not overwritten) in `ring`.
    fn capture_valid(&self, cap: TriggerCapture) -> bool {
        let age = self.total_written.saturating_sub(cap.start_seq);
        age <= SCOPE_RING_CAPACITY as u64
    }

    fn capture_available_samples(&self, cap: TriggerCapture) -> usize {
        let end = cap.valid_end.unwrap_or(self.total_written);
        end.saturating_sub(cap.start_seq)
            .min(SCOPE_RING_CAPACITY as u64) as usize
    }

    fn effective_ms_per_frame(&self) -> f32 {
        (self.window_samples as f32 / self.sample_rate) * 1000.0
    }

    fn active_mode(&self) -> ScopeActiveMode {
        match self.trigger_threshold {
            None => ScopeActiveMode::Roll,
            Some((_, ScopeMode::Roll)) => {
                if self.pending_trigger.is_some() || self.completed_capture.is_some() {
                    ScopeActiveMode::Trig
                } else {
                    ScopeActiveMode::Wait
                }
            }
            Some((_, ScopeMode::Wait | ScopeMode::Auto)) => {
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
            Some((_, ScopeMode::Single)) => {
                if self.completed_capture.is_some() && !self.single_armed {
                    ScopeActiveMode::Single
                } else {
                    ScopeActiveMode::Arm
                }
            }
        }
    }

    /// Copy up to `len` contiguous full-rate samples from `ring` starting at `start_seq`.
    fn copy_ring_slice(&self, start_seq: u64, len: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; len];
        let start_idx = (start_seq as usize) & SCOPE_RING_MASK;
        let first = len.min(SCOPE_RING_CAPACITY - start_idx);
        out[..first].copy_from_slice(&self.ring[start_idx..start_idx + first]);
        if first < len {
            out[first..].copy_from_slice(&self.ring[..len - first]);
        }
        out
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
        let use_envelope = req_window > SCOPE_DISPLAY_POINTS;
        let (
            data_vec,
            env_min_vec,
            env_max_vec,
            trace_min,
            trace_max,
            display_samples,
            valid_start,
            valid_end,
            read_offset,
        ) = if !has_valid_trace {
            let len = req_window.min(SCOPE_DISPLAY_POINTS);
            (vec![0.0f32; len], None, None, 0.0f32, 0.0f32, len, 0, 0, 0)
        } else if !use_envelope {
            // Full-rate: one column per sample (<= 1024 samples).
            let mut data = vec![0.0f32; req_window];
            let mut lo = f32::MAX;
            let mut hi = f32::MIN;
            let start_idx = (start_seq as usize) & SCOPE_RING_MASK;
            let first = avail_samples.min(SCOPE_RING_CAPACITY - start_idx);
            data[pad_left..pad_left + first]
                .copy_from_slice(&self.ring[start_idx..start_idx + first]);
            if first < avail_samples {
                data[pad_left + first..pad_left + avail_samples]
                    .copy_from_slice(&self.ring[..avail_samples - first]);
            }
            for &v in &data[pad_left..pad_left + avail_samples] {
                if v < lo {
                    lo = v;
                }
                if v > hi {
                    hi = v;
                }
            }
            if lo == f32::MAX {
                lo = 0.0;
            }
            if hi == f32::MIN {
                hi = 0.0;
            }
            let ro = if active_mode == ScopeActiveMode::Roll {
                req_window - 1
            } else {
                0
            };
            (
                data,
                None,
                None,
                lo,
                hi,
                req_window,
                pad_left,
                pad_left + avail_samples,
                ro,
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
                for off in s_lo..s_hi {
                    let seq = start_seq + (off - real_lo) as u64;
                    let v = self.ring[(seq as usize) & SCOPE_RING_MASK];
                    if off == s_lo && !is_roll {
                        rep = v;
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
            if v_start > v_end {
                v_start = 0;
            }
            if global_lo == f32::MAX {
                global_lo = 0.0;
            }
            if global_hi == f32::MIN {
                global_hi = 0.0;
            }
            let ro = if is_roll { cols - 1 } else { 0 };
            (
                data,
                Some(min_b),
                Some(max_b),
                global_lo,
                global_hi,
                cols,
                v_start,
                v_end,
                ro,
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

        let trigger_level = if self.is_trigger_follower {
            None
        } else {
            match self.trigger_threshold {
                None => None,
                Some((t, ScopeMode::Wait | ScopeMode::Roll)) => Some(t as f64),
                Some((_, ScopeMode::Auto | ScopeMode::Single)) => {
                    Some(self.active_trigger_level as f64)
                }
            }
        };

        // Always feed YIN a full-rate slice from `ring` (at any timebase!):
        // - Held `Single`: slice from the frozen capture so pitch stays frozen.
        // - Live modes: slice the latest `YIN_SLICE_LEN` continuous samples.
        let recent_cutoff = ((AUDIO_MAX_PERIOD_MS / 1000.0) * self.sample_rate) as u32;
        let (yin_slice, fallback_hz) =
            if self.output_type == OutputType::Cv && peak_to_peak >= MIN_ACTIVE_SPAN {
                let slice = if active_mode == ScopeActiveMode::Single && has_valid_trace {
                    let avail = self
                        .total_written
                        .saturating_sub(start_seq)
                        .min(SCOPE_RING_CAPACITY as u64) as usize;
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
            (raw_trigger_offset as f64) * (SCOPE_DISPLAY_POINTS as f64 / req_window as f64)
        } else {
            raw_trigger_offset as f64
        };

        let stats = ScopeStats {
            min: min as f64,
            max: max as f64,
            peak_to_peak: peak_to_peak as f64,
            read_offset: read_offset as u32,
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
            timebase_label: if self.pinned_division.is_some() {
                self.musical_division.label()
            } else {
                None
            },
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

    /// Estimate fundamental frequency (Hz) on demand from recent full-rate ring
    /// slices using YIN. Checks the newest slice first and falls back across up
    /// to 3 preceding slices (~128 ms total) so a click landing right on a
    /// percussive attack transient or quiet decay tail still recognizes pitched
    /// audio without misclassifying noise.
    fn estimate_recent_yin_hz(&self) -> Option<f64> {
        let avail = self
            .total_written
            .saturating_sub(self.continuous_start)
            .min(SCOPE_RING_CAPACITY as u64) as usize;
        if avail < 64 {
            return None;
        }
        let len = avail.min(YIN_SLICE_LEN);
        for step in 0..4usize {
            let offset = step * len;
            if offset + len > avail {
                break;
            }
            let start = self.total_written - (offset + len) as u64;
            let slice = self.copy_ring_slice(start, len);
            if let Some(hz) = estimate_hz_yin(&slice, self.sample_rate) {
                return Some(hz);
            }
        }
        None
    }

    /// Scan the full-rate ring for accurate voltage extrema `(min, max)` used
    /// by one-shot `AUTO` vertical range fitting:
    /// - Held `SINGLE` capture: inspects only the frozen capture's visible window.
    /// - Live / paused ring: inspects the latest 1 bar (at least the visible
    ///   window and at least 1 s, capped to the recorded ring) so percussive or
    ///   amplitude-modulated signals frame their true musical peaks regardless
    ///   of which millisecond `AUTO` is clicked.
    pub(crate) fn auto_range_extrema(&self) -> Option<(f32, f32)> {
        let (start_seq, count) = if self.is_single_mode()
            && !self.single_armed
            && let Some(cap) = self.completed_capture
            && self.capture_valid(cap)
        {
            let avail = self
                .capture_available_samples(cap)
                .min(self.window_samples.max(16));
            (cap.start_seq, avail)
        } else {
            let bar_samples =
                ((60.0 / self.bpm) * self.beats_per_bar as f32 * self.sample_rate).round() as usize;
            let min_scan = self.sample_rate.round().max(16.0) as usize;
            let scan_window = bar_samples
                .max(self.window_samples)
                .clamp(min_scan, SCOPE_RING_CAPACITY);
            let avail =
                (self.total_written.min(SCOPE_RING_CAPACITY as u64) as usize).min(scan_window);
            (self.total_written.saturating_sub(avail as u64), avail)
        };

        if count == 0 {
            return None;
        }

        let mut lo = f32::MAX;
        let mut hi = f32::MIN;
        let start_idx = (start_seq as usize) & SCOPE_RING_MASK;
        let first = count.min(SCOPE_RING_CAPACITY - start_idx);
        for &v in &self.ring[start_idx..start_idx + first] {
            if v.is_finite() {
                if v < lo {
                    lo = v;
                }
                if v > hi {
                    hi = v;
                }
            }
        }
        if first < count {
            for &v in &self.ring[..count - first] {
                if v.is_finite() {
                    if v < lo {
                        lo = v;
                    }
                    if v > hi {
                        hi = v;
                    }
                }
            }
        }
        (lo <= hi).then_some((lo, hi))
    }

    /// Recommended rising-edge trigger threshold (volts) for this lane:
    /// snaps cleanly to 0 V when the signal straddles zero symmetrically, else
    /// uses the rounded midpoint of its recent voltage extrema.
    pub(crate) fn recommended_trigger_threshold(&self) -> f32 {
        let fallback = if self.env_initialized {
            (self.env_min, self.env_max)
        } else {
            (0.0, 0.0)
        };
        let (lo, hi) = self.auto_range_extrema().unwrap_or(fallback);
        let span = (hi - lo).max(0.0);
        if span < MIN_ACTIVE_SPAN {
            return 0.0;
        }
        let mid = 0.5 * (lo + hi);
        if lo < -0.15 * span && hi > 0.15 * span && mid.abs() < 0.15 * span {
            0.0
        } else {
            (mid * 100.0).round() / 100.0
        }
    }

    pub(crate) fn is_single_mode(&self) -> bool {
        matches!(self.trigger_threshold, Some((_, ScopeMode::Single)))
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

/// One-shot `AUTO` across all lanes/channels of a `.scope()` call:
/// - chooses the widest active audio window if any lane is audio-rate, else the
///   widest musical division (`1 bar` over `1 beat`),
/// - chooses `TRIG` (with 0 V or signal-midpoint threshold) when any lane is
///   periodic audio, or `ROLL` for slow CV, gates/triggers, and aperiodic
///   signals like noise (preserving `SINGLE` mode if already active),
/// - applies both immediately against the existing full-rate ring buffers.
pub(crate) fn auto_fit_group_timebase(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) -> ScopeTimebaseResult {
    let mut widest_periodic_ms: Option<f32> = None;
    let mut widest_aperiodic_ms: Option<f32> = None;
    let mut slowest: Option<(MusicalDivision, f32)> = None;
    let mut first_periodic_key: Option<&ScopeBufferKey> = None;
    let mut preserve_single = false;

    for key in keys {
        let Some(buf) = scopes.get(key) else {
            continue;
        };
        if buf.is_single_mode() {
            preserve_single = true;
        }
        match buf.recommended_timebase() {
            SharedTimebaseTarget::AudioPeriodic(ms) => {
                if first_periodic_key.is_none() {
                    first_periodic_key = Some(key);
                }
                widest_periodic_ms = Some(widest_periodic_ms.map_or(ms, |cur| cur.max(ms)));
            }
            SharedTimebaseTarget::AudioAperiodic(ms) => {
                widest_aperiodic_ms = Some(widest_aperiodic_ms.map_or(ms, |cur| cur.max(ms)));
            }
            SharedTimebaseTarget::Slow(div, ms) => {
                slowest = Some(match slowest {
                    None => (div, ms),
                    Some((cur_div, cur_ms)) => {
                        if div == MusicalDivision::Bar && cur_div != MusicalDivision::Bar {
                            (div, ms)
                        } else if cur_div == MusicalDivision::Bar && div != MusicalDivision::Bar {
                            (cur_div, cur_ms)
                        } else if ms > cur_ms {
                            (div, ms)
                        } else {
                            (cur_div, cur_ms)
                        }
                    }
                });
            }
        }
    }

    let widest_audio_ms = match (widest_periodic_ms, widest_aperiodic_ms) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) | (None, Some(a)) => Some(a),
        (None, None) => None,
    };

    let (chosen_ms, chosen_div) = if let Some(ms) = widest_audio_ms {
        (Some(ms), None)
    } else if let Some((div, _)) = slowest {
        (None, div.as_str())
    } else {
        (Some(DEFAULT_CV_TIMEBASE_MS), None)
    };

    let (chosen_trigger_mode, chosen_threshold) = if preserve_single {
        (None, None)
    } else if widest_periodic_ms.is_some() {
        let ref_key = master.or(first_periodic_key);
        let thresh = ref_key
            .and_then(|k| scopes.get(k))
            .map(ScopeBuffer::recommended_trigger_threshold)
            .unwrap_or(0.0);
        (Some("trig"), Some(thresh))
    } else {
        (Some("roll"), None)
    };

    let mut group_range_min = f32::MAX;
    let mut group_range_max = f32::MIN;

    for key in keys {
        if let Some(buf) = scopes.get_mut(key) {
            buf.set_timebase_override(chosen_ms, chosen_div);
            if let Some(mode) = chosen_trigger_mode {
                if let Some(thresh) = chosen_threshold {
                    buf.set_trigger_threshold(thresh);
                }
                buf.set_trigger_mode(mode);
            }
            if let Some((lo, hi)) = buf.auto_range_extrema() {
                group_range_min = group_range_min.min(lo);
                group_range_max = group_range_max.max(hi);
            }
        }
    }

    if chosen_trigger_mode == Some("trig")
        && let Some(master_key) = master
    {
        let master_info = scopes
            .get_mut(master_key)
            .and_then(|buf| buf.latest_trigger_age_and_offset());
        for key in keys {
            if key == master_key {
                continue;
            }
            if let Some(buf) = scopes.get_mut(key) {
                buf.sync_trigger_role_from_ring(master_info);
            }
        }
    }

    let (range_min, range_max) = if group_range_min <= group_range_max {
        (Some(group_range_min as f64), Some(group_range_max as f64))
    } else {
        (None, None)
    };

    ScopeTimebaseResult {
        ms: chosen_ms.map(|v| v as f64),
        division: chosen_div.map(str::to_string),
        trigger_mode: chosen_trigger_mode.map(str::to_string),
        trigger_threshold: chosen_threshold.map(|v| v as f64),
        range_min,
        range_max,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: f32 = 48_000.0;

    fn push_sine(scope: &mut ScopeBuffer, freq: f32, amp: f32, offset: f32, seconds: f32) {
        let total = (seconds * SR) as usize;
        for n in 0..total {
            let t = n as f32 / SR;
            scope.push(offset + amp * (std::f32::consts::TAU * freq * t).sin());
        }
    }

    #[test]
    fn default_timebase_stays_steady_and_one_shot_auto_fit_snaps_to_signal() {
        // Default CV scope starts at a steady 500 ms in ROLL mode and does NOT jump on its own.
        let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
        push_sine(&mut scope, 261.63, 5.0, 0.0, 0.5);
        let before = scope.compute_stats();
        assert_eq!(before.active_mode, ScopeActiveMode::Roll);
        assert!(
            (before.ms_per_frame - 500.0).abs() < 1.0,
            "default CV timebase must stay steady at 500 ms until Fit is clicked, got {}",
            before.ms_per_frame
        );
        let hz = before
            .detected_hz
            .expect("detected Hz for C4 at default 500 ms");
        assert!((hz - 261.63).abs() < 2.0, "expected ~261.63 Hz, got {hz}");

        // Recommended timebase for C4 (3.82 ms * 3 = 11.5 ms) snaps to 10 ms.
        assert!(matches!(
            scope.recommended_timebase(),
            SharedTimebaseTarget::AudioPeriodic(ms) if (ms - 10.0).abs() < 0.1
        ));

        // 440 Hz unipolar sine [0, 5] at 10 ms: threshold is manual (0 V by default,
        // does not auto-shift to midpoint), and set_trigger_threshold moves it to +2.5 V.
        let mut unipolar =
            ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        push_sine(&mut unipolar, 440.0, 2.5, 2.5, 0.2);
        assert!((unipolar.compute_stats().trigger_level.unwrap() - 0.0).abs() < 1e-4);

        unipolar.set_trigger_threshold(2.5);
        push_sine(&mut unipolar, 440.0, 2.5, 2.5, 0.5);
        let ustats = unipolar.compute_stats();
        assert_eq!(ustats.active_mode, ScopeActiveMode::Trig);
        assert!((ustats.trigger_level.unwrap() - 2.5).abs() < 1e-4);
        let uhz = ustats.detected_hz.expect("detected Hz for 440 Hz unipolar");
        assert!((uhz - 440.0).abs() < 1.0);

        // High-frequency 2000 Hz wave recommends 1 ms or 2 ms zoomed window.
        let mut high = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
        push_sine(&mut high, 2000.0, 3.0, 0.0, 0.4);
        assert!(matches!(
            high.recommended_timebase(),
            SharedTimebaseTarget::AudioPeriodic(ms) if ms <= 2.0
        ));
    }

    #[test]
    fn trigger_mode_never_auto_switches_and_toggles_cleanly() {
        let mut scope =
            ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        push_sine(&mut scope, 261.63, 5.0, 0.0, 0.4);
        assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

        // 2 s of DC +1.25 V: stays in TRIG mode (no automatic fallback to ROLL).
        for _ in 0..(2.0 * SR) as usize {
            scope.push(1.25);
        }
        assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

        // Explicitly toggling trigger off enters ROLL mode and tracks DC live.
        scope.set_trigger_mode("roll");
        for _ in 0..(0.1 * SR) as usize {
            scope.push(1.25);
        }
        let roll_stats = scope.compute_stats();
        assert_eq!(roll_stats.active_mode, ScopeActiveMode::Roll);
        assert!((roll_stats.min - 1.25).abs() < 0.01);
        assert!((roll_stats.max - 1.25).abs() < 0.01);

        // Explicitly toggling trigger back on re-locks on a periodic signal.
        scope.set_trigger_mode("trig");
        push_sine(&mut scope, 261.63, 5.0, 0.0, 0.4);
        assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);
    }

    #[test]
    fn trig_output_defaults_to_tempo_bar_window_and_preserves_single_sample_spikes() {
        let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Trig, SR);
        scope.set_transport(120.0, 4);

        for n in 0..(0.1 * SR) as usize {
            scope.push(if n == 37 { 5.0 } else { 0.0 });
        }
        let stats = scope.compute_stats();
        assert_eq!(stats.active_mode, ScopeActiveMode::Roll);
        assert_eq!(stats.timebase_label.as_deref(), Some("1 bar"));
        assert!((stats.ms_per_frame - 2000.0).abs() < 1.0);
        assert!(stats.envelope_max.is_some() && stats.envelope_min.is_some());
        assert!((stats.max - 5.0).abs() < 1e-4);

        // Changing BPM to 60 updates the 1-bar window to 4000 ms immediately without losing the spike!
        scope.set_transport(60.0, 4);
        let stats_60 = scope.compute_stats();
        assert_eq!(stats_60.timebase_label.as_deref(), Some("1 bar"));
        assert!((stats_60.ms_per_frame - 4000.0).abs() < 1.0);
        assert!((stats_60.max - 5.0).abs() < 1e-4);
    }

    #[test]
    fn push_block_matches_push_in_auto_mode() {
        let signal = |n: usize| 2.0 + 3.0 * (n as f32 * 0.035).sin();
        let mut per_sample =
            ScopeBuffer::new_with_options(0, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        let mut per_block =
            ScopeBuffer::new_with_options(0, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        let mut start = 0;
        for len in [1, 128, 77, 512, 33, 1024].into_iter().cycle().take(50) {
            let range = start..start + len;
            for n in range.clone() {
                per_sample.push(signal(n));
            }
            per_block.push_block(range, signal);
            assert_eq!(per_sample.total_written, per_block.total_written);
            assert_eq!(per_sample.pending_trigger, per_block.pending_trigger);
            assert_eq!(per_sample.completed_capture, per_block.completed_capture);
            assert_eq!(
                per_sample.get_buffer().to_vec(),
                per_block.get_buffer().to_vec()
            );
            start += len;
        }
    }

    #[test]
    fn roll_read_offset_points_to_newest_written_sample() {
        let mut scope = ScopeBuffer::new_with_options(0, None, Some("bar"), OutputType::Trig, SR);
        for _ in 0..(2.5 * SR) as usize {
            scope.push(4.0);
        }
        for _ in 0..(0.5 * SR) as usize {
            scope.push(-1.0);
        }
        let (buf, stats) = scope.snapshot_work().finish();
        let newest = buf[stats.read_offset as usize];
        assert!((newest - (-1.0)).abs() < 1e-4);
    }

    #[test]
    fn set_timebase_override_pins_fixed_ms_and_musical_divisions() {
        let mut scope =
            ScopeBuffer::new_with_options(0, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        scope.set_timebase_override(Some(50.0), None);
        push_sine(&mut scope, 261.63, 5.0, 0.0, 0.4);
        let pinned = scope.compute_stats();
        assert!((pinned.ms_per_frame - 50.0).abs() < 0.1);
        assert_eq!(pinned.timebase_label, None);

        scope.set_timebase_override(None, Some("beat"));
        scope.set_transport(120.0, 4);
        let beat120 = scope.compute_stats();
        assert_eq!(beat120.timebase_label.as_deref(), Some("1 beat"));
        assert!((beat120.ms_per_frame - 500.0).abs() < 1.0);

        scope.set_transport(60.0, 4);
        let beat60 = scope.compute_stats();
        assert_eq!(beat60.timebase_label.as_deref(), Some("1 beat"));
        assert!((beat60.ms_per_frame - 1000.0).abs() < 1.0);
    }

    #[test]
    fn auto_fit_group_timebase_aligns_poly_and_silent_lanes_and_lfo_to_bar() {
        let make_key = |lane: u32| ScopeBufferKey {
            module_id: "osc".into(),
            port_name: "output".into(),
            lane,
            side: None,
            ms_per_frame: 0,
            trigger_threshold: Some((0, ScopeMode::Auto)),
            timebase_division: None,
            trigger_source: None,
        };
        let keys = vec![make_key(0), make_key(1), make_key(2)];
        let mut scopes: HashMap<ScopeBufferKey, ScopeBuffer> = keys
            .iter()
            .map(|k| {
                (
                    k.clone(),
                    ScopeBuffer::new_with_options(
                        50,
                        Some((0, ScopeMode::Auto)),
                        None,
                        OutputType::Cv,
                        SR,
                    ),
                )
            })
            .collect();

        // Feed C3 (130.81 Hz -> 20 ms), B3 (246.94 Hz -> 10 ms), and silence (0V).
        let total = (SR * 0.4) as usize;
        for i in 0..total {
            let t = i as f32 / SR;
            scopes
                .get_mut(&keys[0])
                .unwrap()
                .push((std::f32::consts::TAU * 130.81 * t).sin() * 5.0);
            scopes
                .get_mut(&keys[1])
                .unwrap()
                .push((std::f32::consts::TAU * 246.94 * t).sin() * 5.0);
            scopes.get_mut(&keys[2]).unwrap().push(0.0);
        }

        // Before clicking Fit, all three stayed fixed at 50 ms.
        for k in &keys {
            assert!((scopes[k].compute_stats().ms_per_frame - 50.0).abs() < 0.1);
        }

        // One-shot Auto picks widest active audio window (20 ms) + TRIG at 0 V.
        let result = auto_fit_group_timebase(&keys, None, &mut scopes);
        assert_eq!(result.ms, Some(20.0));
        assert_eq!(result.division, None);
        assert_eq!(result.trigger_mode.as_deref(), Some("trig"));
        assert_eq!(result.trigger_threshold, Some(0.0));
        for (idx, k) in keys.iter().enumerate() {
            let stats = scopes[k].compute_stats();
            assert!(
                (stats.ms_per_frame - 20.0).abs() < 0.1,
                "lane {idx} expected 20 ms, got {}",
                stats.ms_per_frame
            );
        }

        // Now feed a 0.5 Hz LFO on all lanes and click Auto again -> snaps to 1 bar + ROLL.
        let lfo_total = (SR * 2.5) as usize;
        for i in 0..lfo_total {
            let v = (std::f32::consts::TAU * 0.5 * (i as f32 / SR)).sin() * 5.0;
            for k in &keys {
                scopes.get_mut(k).unwrap().push(v);
            }
        }
        let slow_res = auto_fit_group_timebase(&keys, None, &mut scopes);
        assert_eq!(slow_res.ms, None);
        assert_eq!(slow_res.division.as_deref(), Some("bar"));
        assert_eq!(slow_res.trigger_mode.as_deref(), Some("roll"));
        assert_eq!(slow_res.trigger_threshold, None);
        for k in &keys {
            let stats = scopes[k].compute_stats();
            assert_eq!(stats.timebase_label.as_deref(), Some("1 bar"));
            assert_eq!(stats.active_mode, ScopeActiveMode::Roll);
        }
    }

    #[test]
    fn master_follower_trigger_preserves_quadrature_phase_and_synced_roll_fallback() {
        let mut master =
            ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        let mut follower =
            ScopeBuffer::new_with_options(10, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);

        let n = (SR * 0.4) as usize;
        for i in 0..n {
            let t = i as f32 / SR;
            let phase = std::f32::consts::TAU * 261.63 * t;
            let step = master.push_as_master(phase.sin() * 5.0);
            follower.push_as_follower(phase.cos() * 5.0, step);
        }

        let m_stats = master.compute_stats();
        let f_stats = follower.compute_stats();
        assert_eq!(m_stats.active_mode, ScopeActiveMode::Trig);
        assert_eq!(f_stats.active_mode, ScopeActiveMode::Trig);
        let m_trig = m_stats
            .trigger_level
            .expect("master should report trigger level") as f32;
        assert!(f_stats.trigger_level.is_none());

        let m0 = master.get_buffer()[0];
        let f0 = follower.get_buffer()[0];
        assert!(
            m0 >= m_trig - 0.01 && m0 < m_trig + 0.25,
            "master sample 0 should sit right on the rising trigger threshold ({m_trig} V), got {m0}"
        );
        assert!(
            f0 > 4.95,
            "quadrature follower sample 0 should be right at +5 V peak, got {f0}"
        );

        // Explicitly toggling both to ROLL switches master & follower cleanly.
        master.set_trigger_mode("roll");
        follower.set_trigger_mode("roll");
        for _ in 0..512 {
            let step = master.push_as_master(0.0);
            follower.push_as_follower(0.0, step);
        }
        assert_eq!(master.compute_stats().active_mode, ScopeActiveMode::Roll);
        assert_eq!(follower.compute_stats().active_mode, ScopeActiveMode::Roll);
    }

    #[test]
    fn aperiodic_noise_reports_unknown_frequency_and_sane_auto_timebase() {
        let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
        let mut rng: u32 = 0x1234_5678;
        let n = (SR * 0.25) as usize;
        for _ in 0..n {
            // xorshift32 white noise in [-5, +5] V
            rng ^= rng << 13;
            rng ^= rng >> 17;
            rng ^= rng << 5;
            let sample = ((rng as f32 / u32::MAX as f32) * 2.0 - 1.0) * 5.0;
            scope.push(sample);
        }
        let stats = scope.compute_stats();
        assert!(
            stats.detected_hz.is_none(),
            "white noise should report unknown frequency, got {:?}",
            stats.detected_hz
        );
        assert_eq!(
            scope.recommended_timebase(),
            SharedTimebaseTarget::AudioAperiodic(AUTO_APERIODIC_AUDIO_MS),
        );

        // Unipolar audio [1, 8] V: AUTO chooses TRIG at midpoint ~4.5 V.
        let key = ScopeBufferKey {
            module_id: "u".into(),
            port_name: "output".into(),
            lane: 0,
            side: None,
            ms_per_frame: 0,
            trigger_threshold: None,
            timebase_division: None,
            trigger_source: None,
        };
        let mut uni = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
        push_sine(&mut uni, 261.63, 3.5, 4.5, 0.3);
        let mut map = HashMap::from([(key.clone(), uni)]);
        let res = auto_fit_group_timebase(std::slice::from_ref(&key), None, &mut map);
        assert_eq!(res.ms, Some(10.0));
        assert_eq!(res.trigger_mode.as_deref(), Some("trig"));
        assert!((res.trigger_threshold.unwrap() - 4.5).abs() < 0.1);
        assert_eq!(map[&key].compute_stats().active_mode, ScopeActiveMode::Trig);

        // White noise: AUTO chooses 20 ms ROLL (not TRIG).
        let mut noise_map = HashMap::from([(key.clone(), scope)]);
        let nres = auto_fit_group_timebase(std::slice::from_ref(&key), None, &mut noise_map);
        assert_eq!(nres.ms, Some(20.0));
        assert_eq!(nres.trigger_mode.as_deref(), Some("roll"));
        assert_eq!(
            noise_map[&key].compute_stats().active_mode,
            ScopeActiveMode::Roll
        );
    }

    #[test]
    fn untriggered_wait_and_stalled_trig_report_live_envelope_stats() {
        // Trigger threshold at 0 V while signal swings strictly between +2 V and +8 V:
        // never crosses 0 V (stays in WAIT), yet stats report the live [2, 8] V range and pitch.
        let mut scope =
            ScopeBuffer::new_with_options(20, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        push_sine(&mut scope, 261.63, 3.0, 5.0, 0.3);
        let wait_stats = scope.compute_stats();
        assert_eq!(wait_stats.active_mode, ScopeActiveMode::Wait);
        assert!(
            (wait_stats.min - 2.0).abs() < 0.25,
            "expected live min ~2 V while waiting, got {}",
            wait_stats.min
        );
        assert!(
            (wait_stats.max - 8.0).abs() < 0.25,
            "expected live max ~8 V while waiting, got {}",
            wait_stats.max
        );
        let hz = wait_stats
            .detected_hz
            .expect("live pitch should still detect while waiting for trigger");
        assert!((hz - 261.63).abs() < 2.0, "expected ~261.63 Hz, got {hz}");

        // Move trigger into signal -> locks into TRIG; then move signal above trigger
        // so capture goes stale -> stats switch back to live envelope.
        scope.set_trigger_threshold(5.0);
        push_sine(&mut scope, 261.63, 3.0, 5.0, 0.2);
        assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Trig);

        push_sine(&mut scope, 261.63, 1.0, 12.0, 0.5);
        let stale_stats = scope.compute_stats();
        assert!(
            stale_stats.max > 12.5,
            "stalled TRIG capture should report new live max ~13 V, got {}",
            stale_stats.max
        );
    }

    #[test]
    fn single_mode_captures_freezes_zooms_and_rearms() {
        let mut scope = ScopeBuffer::new_with_options(
            500,
            Some((0, ScopeMode::Single)),
            None,
            OutputType::Cv,
            SR,
        );
        // Starts armed before any crossing occurs.
        for _ in 0..256 {
            scope.push(-1.0);
        }
        assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Arm);

        // Feed a 261.63 Hz sine -> captures one 500 ms shot and enters `Single` (HELD).
        push_sine(&mut scope, 261.63, 4.0, 0.0, 0.6);
        let held = scope.compute_stats();
        assert_eq!(held.active_mode, ScopeActiveMode::Single);
        assert!((held.max - 4.0).abs() < 0.1);
        assert!(held.envelope_max.is_some());
        let frozen_buf: Vec<f32> = scope.get_buffer().to_vec();

        // Feed a totally different amplitude (9 V) and silence for > 6 s (past full ring):
        // frozen shot must not budge or get overwritten!
        push_sine(&mut scope, 440.0, 9.0, 0.0, 0.3);
        for _ in 0..(6.0 * SR) as usize {
            scope.push(0.0);
        }
        assert!(scope.frozen);
        let still_held = scope.compute_stats();
        assert_eq!(still_held.active_mode, ScopeActiveMode::Single);
        assert_eq!(scope.get_buffer().to_vec(), frozen_buf);
        assert!((still_held.max - 4.0).abs() < 0.1);

        // Zoom INTO the frozen 500 ms shot down to 10 ms -> switches straight to
        // full-rate un-decimated samples with exact 261.63 Hz pitch!
        scope.set_timebase_override(Some(10.0), None);
        let zoomed = scope.compute_stats();
        assert_eq!(zoomed.active_mode, ScopeActiveMode::Single);
        assert!((zoomed.ms_per_frame - 10.0).abs() < 0.1);
        assert!(zoomed.envelope_max.is_none());
        assert_eq!(zoomed.display_samples, 480);
        assert!((zoomed.max - 4.0).abs() < 0.1);
        let hz = zoomed
            .detected_hz
            .expect("full-rate pitch on zoomed SINGLE");
        assert!((hz - 261.63).abs() < 1.5, "expected ~261.63 Hz, got {hz}");

        // Re-arm -> waits until next crossing, then captures the new 9 V wave.
        scope.set_trigger_mode("arm");
        assert_eq!(scope.compute_stats().active_mode, ScopeActiveMode::Arm);
        push_sine(&mut scope, 440.0, 9.0, 0.0, 0.2);
        let recaptured = scope.compute_stats();
        assert_eq!(recaptured.active_mode, ScopeActiveMode::Single);
        assert!((recaptured.max - 9.0).abs() < 0.2);
    }

    #[test]
    fn retroactive_timebase_zoom_in_roll_mode_needs_no_refill() {
        let mut scope = ScopeBuffer::new_with_options(0, None, Some("bar"), OutputType::Cv, SR);
        scope.set_transport(120.0, 4);
        // Push 2 seconds (1 bar) of C4 sine.
        push_sine(&mut scope, 261.63, 5.0, 0.0, 2.0);
        let bar_stats = scope.compute_stats();
        assert!((bar_stats.ms_per_frame - 2000.0).abs() < 1.0);
        assert!(bar_stats.envelope_max.is_some());

        // Immediately zoom to 10 ms without pushing a single extra sample!
        scope.set_timebase_override(Some(10.0), None);
        let (zoom_buf, zoom_stats) = scope.snapshot_work().finish();
        assert!((zoom_stats.ms_per_frame - 10.0).abs() < 0.1);
        assert!(zoom_stats.envelope_max.is_none());
        assert_eq!(zoom_buf.len(), 480);
        assert!((zoom_stats.max - 5.0).abs() < 0.05);
        assert!((zoom_stats.min - (-5.0)).abs() < 0.05);
    }

    #[test]
    fn paused_ring_supports_auto_timebase_zoom_trigger_toggle_and_threshold_scrub() {
        let mut scope = ScopeBuffer::new_with_options(0, None, None, OutputType::Cv, SR);
        push_sine(&mut scope, 261.63, 5.0, 0.0, 0.6);

        // Engine is now paused: push ZERO additional samples below.
        // 1. Toggle ROLL -> TRIG: immediately locks on a rising 0 V crossing in the ring.
        scope.set_trigger_mode("trig");
        let (trig_buf, trig_stats) = scope.snapshot_work().finish();
        assert_eq!(trig_stats.active_mode, ScopeActiveMode::Trig);
        assert!(trig_buf[0] >= 0.0 && trig_buf[0] < 0.5);

        // 2. Zoom timebase 500 ms -> 10 ms while paused.
        scope.set_timebase_override(Some(10.0), None);
        let (zoom_buf, zoom_stats) = scope.snapshot_work().finish();
        assert_eq!(zoom_stats.active_mode, ScopeActiveMode::Trig);
        assert!((zoom_stats.ms_per_frame - 10.0).abs() < 0.1);
        assert_eq!(zoom_buf.len(), 480);
        assert!(zoom_buf[0] >= 0.0 && zoom_buf[0] < 0.3);

        // 3. Scrub trigger threshold to +2.5 V while paused: sample 0 moves to +2.5 V!
        scope.set_trigger_threshold(2.5);
        let (scrub_buf, scrub_stats) = scope.snapshot_work().finish();
        assert_eq!(scrub_stats.active_mode, ScopeActiveMode::Trig);
        assert!(
            scrub_buf[0] >= 2.5 && scrub_buf[0] < 2.8,
            "expected sample 0 right above +2.5 V, got {}",
            scrub_buf[0]
        );

        // 4. Zoom back OUT to 200 ms while paused: finds an earlier crossing spanning 200 ms.
        scope.set_timebase_override(Some(200.0), None);
        let (_, wide_stats) = scope.snapshot_work().finish();
        assert_eq!(wide_stats.active_mode, ScopeActiveMode::Trig);
        assert!((wide_stats.ms_per_frame - 200.0).abs() < 0.5);
        assert!(wide_stats.envelope_max.is_some());
    }

    #[test]
    fn partial_buffer_reports_valid_column_span_without_stretching_or_zero_padding() {
        // 1. ROLL decimated: 0.5 s of [2, 8] V sine viewed at 2000 ms -> right 1/4 only (768..1024).
        let mut roll = ScopeBuffer::new_with_options(500, None, None, OutputType::Cv, SR);
        push_sine(&mut roll, 261.63, 3.0, 5.0, 0.5);
        roll.set_timebase_override(Some(2000.0), None);
        let roll_stats = roll.compute_stats();
        assert_eq!(roll_stats.active_mode, ScopeActiveMode::Roll);
        assert_eq!(roll_stats.display_samples, 1024);
        assert_eq!(roll_stats.valid_start, 768);
        assert_eq!(roll_stats.valid_end, 1024);
        assert!(
            roll_stats.min >= 1.9 && roll_stats.max <= 8.1,
            "uncaptured region must not pollute min/max with 0 V: [{}, {}]",
            roll_stats.min,
            roll_stats.max
        );

        // 2. TRIG decimated while paused: 0.5 s at 10 ms TRIG -> zoom out to 2000 ms -> left ~1/4.
        let mut trig = ScopeBuffer::new_with_options(
            10,
            Some((5000, ScopeMode::Auto)),
            None,
            OutputType::Cv,
            SR,
        );
        push_sine(&mut trig, 261.63, 3.0, 5.0, 0.5);
        trig.set_timebase_override(Some(2000.0), None);
        let trig_stats = trig.compute_stats();
        assert_eq!(trig_stats.active_mode, ScopeActiveMode::Trig);
        assert_eq!(trig_stats.display_samples, 1024);
        assert_eq!(trig_stats.valid_start, 0);
        assert!(
            (250..=256).contains(&trig_stats.valid_end),
            "expected ~1/4 of 1024 cols, got {}",
            trig_stats.valid_end
        );
        assert!(trig_stats.min >= 1.9 && trig_stats.max <= 8.1);

        // 3. SINGLE decimated: capture 0.5 s, stop, zoom out to 2000 ms -> left ~1/4.
        let mut single = ScopeBuffer::new_with_options(
            500,
            Some((5000, ScopeMode::Single)),
            None,
            OutputType::Cv,
            SR,
        );
        push_sine(&mut single, 261.63, 3.0, 5.0, 0.51);
        assert_eq!(single.compute_stats().active_mode, ScopeActiveMode::Single);
        single.set_timebase_override(Some(2000.0), None);
        let single_stats = single.compute_stats();
        assert_eq!(single_stats.active_mode, ScopeActiveMode::Single);
        assert_eq!(single_stats.display_samples, 1024);
        assert_eq!(single_stats.valid_start, 0);
        assert!(
            (254..=265).contains(&single_stats.valid_end),
            "expected ~1/4 of 1024 cols, got {}",
            single_stats.valid_end
        );
        assert!(single_stats.min >= 1.9 && single_stats.max <= 8.1);

        // 4. Full-rate partial (5 ms in 20 ms = 240 / 960 samples): ROLL right-aligned.
        let mut short_roll = ScopeBuffer::new_with_options(20, None, None, OutputType::Cv, SR);
        push_sine(&mut short_roll, 440.0, 3.0, 5.0, 0.005);
        let short_stats = short_roll.compute_stats();
        assert!(short_stats.envelope_max.is_none());
        assert_eq!(short_stats.display_samples, 960);
        assert_eq!(short_stats.valid_start, 720);
        assert_eq!(short_stats.valid_end, 960);
        assert!(short_stats.min >= 1.9 && short_stats.max <= 8.1);

        // 5. WAIT / ARM with no crossing reports an empty valid span (0..0).
        let mut wait =
            ScopeBuffer::new_with_options(20, Some((0, ScopeMode::Auto)), None, OutputType::Cv, SR);
        push_sine(&mut wait, 261.63, 3.0, 5.0, 0.05);
        let wait_stats = wait.compute_stats();
        assert_eq!(wait_stats.active_mode, ScopeActiveMode::Wait);
        assert_eq!(wait_stats.valid_start, 0);
        assert_eq!(wait_stats.valid_end, 0);
    }

    #[test]
    fn auto_fit_reports_full_bar_range_extrema_for_percussive_signal_even_during_quiet_tail() {
        let key = ScopeBufferKey {
            module_id: "perc".into(),
            port_name: "output".into(),
            lane: 0,
            side: None,
            ms_per_frame: 0,
            trigger_threshold: Some((0, ScopeMode::Auto)),
            timebase_division: None,
            trigger_source: None,
        };
        let mut scope = ScopeBuffer::new_with_options(
            500,
            Some((0, ScopeMode::Auto)),
            None,
            OutputType::Cv,
            SR,
        );
        scope.set_transport(120.0, 4); // 1 bar = 2.0 s

        // 1.0 s percussive decay: starts at +/-9.5 V and decays to ~+/-0.4 V at the tail.
        let total = SR as usize;
        for n in 0..total {
            let t = n as f32 / SR;
            let env = (-3.2 * t).exp();
            let v = 9.5 * env * (std::f32::consts::TAU * 261.63 * t).sin();
            scope.push(v);
        }

        let mut map = HashMap::from([(key.clone(), scope)]);
        let res = auto_fit_group_timebase(std::slice::from_ref(&key), None, &mut map);
        assert_eq!(res.ms, Some(10.0));
        assert_eq!(res.trigger_mode.as_deref(), Some("trig"));
        // The zoomed 10 ms frame sits in the quiet decay tail (< 1 V),
        // while `range_min`/`range_max` preserves the full +/-9.5 V bar peak.
        let tail_stats = map[&key].compute_stats();
        assert!(
            tail_stats.max < 1.0,
            "expected quiet tail, got {}",
            tail_stats.max
        );
        assert!(
            res.range_min.unwrap() < -9.0 && res.range_max.unwrap() > 9.0,
            "expected full-bar +/-9.5 V extrema, got [{:?}, {:?}]",
            res.range_min,
            res.range_max
        );

        // After 2.2 s of a quieter +/-1.5 V signal, the old 9.5 V peak leaves the 1-bar window.
        push_sine(map.get_mut(&key).unwrap(), 261.63, 1.5, 0.0, 2.2);
        let quiet_res = auto_fit_group_timebase(std::slice::from_ref(&key), None, &mut map);
        assert!(
            quiet_res.range_min.unwrap() > -1.6 && quiet_res.range_max.unwrap() < 1.6,
            "expected tightened +/-1.5 V extrema, got [{:?}, {:?}]",
            quiet_res.range_min,
            quiet_res.range_max
        );
    }
}
