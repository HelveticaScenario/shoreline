//! Networked session clock for synced multiplayer playback.
//!
//! Maps wall-clock time (`UNIX_EPOCH` ms, offset-adjusted per peer by the
//! session layer) onto a shared linear bar timeline with monotonic sample-clock
//! smoothing so OS audio callback jitter never steps phase backwards.
//! All operations on [`SessionClockState`] are allocation-free and audio-thread safe.

use std::time::{SystemTime, UNIX_EPOCH};

use modular_core::types::ExternalClockState;
use napi_derive::napi;

use crate::audio::TransportMeter;

/// Linear bar-timeline parameters for a live multiplayer session.
///
/// `origin_ms` is the local wall-clock timestamp (ms since Unix epoch, already
/// shifted by the peer's estimated clock offset to the host) at which the
/// session timeline stood at `origin_bar`.
#[napi(object)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SessionClockConfig {
    pub origin_ms: f64,
    pub origin_bar: f64,
    pub tempo: f64,
    pub numerator: u32,
    pub denominator: u32,
}

impl SessionClockConfig {
    pub(crate) fn is_valid(&self) -> bool {
        if !(self.origin_ms.is_finite()
            && self.origin_bar.is_finite()
            && self.origin_bar.abs() <= 1e9
            && self.tempo.is_finite()
            && (1.0..=999.0).contains(&self.tempo)
            && (1..=64).contains(&self.numerator)
            && (1..=64).contains(&self.denominator))
        {
            return false;
        }
        let bars_per_ms = (self.tempo / 60_000.0) / self.quarters_per_bar();
        bars_per_ms.is_finite() && bars_per_ms > 0.0
    }

    /// Length of one bar in quarter notes.
    #[inline]
    fn quarters_per_bar(&self) -> f64 {
        self.numerator.max(1) as f64 * 4.0 / self.denominator.max(1) as f64
    }

    /// Bar position at `now_ms`.
    #[inline]
    pub(crate) fn bar_at_ms(&self, now_ms: f64) -> f64 {
        let bars_per_ms = (self.tempo / 60_000.0) / self.quarters_per_bar();
        self.origin_bar + (now_ms - self.origin_ms) * bars_per_ms
    }

    #[inline]
    fn bars_per_second(&self) -> f64 {
        (self.tempo / 60.0) / self.quarters_per_bar()
    }

    #[inline]
    fn bars_per_sample(&self, sample_rate: f32) -> f64 {
        let sr = (sample_rate as f64).max(1.0);
        self.bars_per_second() / sr
    }
}

/// Per-buffer snapshot captured once at the start of an audio callback.
#[derive(Debug, Clone, Copy)]
struct SessionBufferSnapshot {
    start_bar: f64,
    bars_per_sample: f64,
    num_frames: usize,
    tempo: f64,
    numerator: u32,
    denominator: u32,
}

/// Maximum fractional rate slew applied per callback to track wall-clock drift
/// without stepping backwards across callbacks.
const MAX_PLL_SLEW: f64 = 0.02;
/// Exponential time constant (in seconds) for PLL drift correction across all tempos.
const PLL_TIME_CONSTANT_SECS: f64 = 0.5;
/// Drift threshold above which the PLL snaps to wall-clock time (e.g. after a
/// transport re-anchor, tempo jump, or OS sleep/wake), bounded in both bars and seconds.
const SNAP_THRESHOLD_BARS: f64 = 0.25;
const SNAP_THRESHOLD_SECS: f64 = 0.25;

/// Audio-thread state for the networked session clock.
pub(crate) struct SessionClockState {
    config: Option<SessionClockConfig>,
    buffer: Option<SessionBufferSnapshot>,
    /// Monotonic bar position at the end of the previous playing callback.
    last_end_bar: Option<f64>,
    pending_start_bar: Option<f64>,
}

fn now_unix_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

impl SessionClockState {
    pub(crate) fn new() -> Self {
        Self {
            config: None,
            buffer: None,
            last_end_bar: None,
            pending_start_bar: None,
        }
    }

    #[inline]
    pub(crate) fn is_active(&self) -> bool {
        self.config.is_some()
    }

    /// Reset timing history after a stream handoff gap so the next buffer snaps
    /// cleanly to wall-clock time during the silent fade-in.
    pub(crate) fn reset_timing(&mut self) {
        self.buffer = None;
        self.last_end_bar = None;
    }

    /// Install or clear the session clock configuration. Invalid configs clear
    /// the clock instead of poisoning phase math with NaN.
    pub(crate) fn install(&mut self, config: Option<SessionClockConfig>) {
        self.buffer = None;
        match config.filter(SessionClockConfig::is_valid) {
            Some(valid) => {
                // Keep `last_end_bar` across minor offset refinements so phase
                // slews smoothly; reset if the clock was previously off.
                if self.config.is_none() {
                    self.last_end_bar = None;
                }
                self.config = Some(valid);
            }
            None => {
                self.config = None;
                self.last_end_bar = None;
                self.pending_start_bar = None;
            }
        }
    }

    /// Capture the session bar anchor once at the start of an audio callback.
    /// While stopped (`is_playing == false`), snaps directly to wall-clock time
    /// so stop -> play re-anchors never inherit stale PLL history.
    pub(crate) fn capture_buffer_state(
        &mut self,
        sample_rate: f32,
        num_frames: usize,
        is_playing: bool,
    ) {
        if self.config.is_some() {
            self.capture_buffer_state_at(now_unix_ms(), sample_rate, num_frames, is_playing);
        } else {
            self.buffer = None;
        }
    }

    pub(crate) fn capture_buffer_state_at(
        &mut self,
        now_ms: f64,
        sample_rate: f32,
        num_frames: usize,
        is_playing: bool,
    ) {
        let Some(cfg) = self.config else {
            self.buffer = None;
            return;
        };
        let wall_bar = cfg.bar_at_ms(now_ms);
        let bars_per_sec = cfg.bars_per_second();
        let nominal_bps = cfg.bars_per_sample(sample_rate);
        if !(wall_bar.is_finite()
            && bars_per_sec.is_finite()
            && bars_per_sec > 0.0
            && nominal_bps.is_finite()
            && nominal_bps > 0.0)
        {
            self.buffer = None;
            return;
        }

        if !is_playing {
            self.last_end_bar = None;
            self.buffer = Some(SessionBufferSnapshot {
                start_bar: wall_bar,
                bars_per_sample: nominal_bps,
                num_frames,
                tempo: cfg.tempo,
                numerator: cfg.numerator,
                denominator: cfg.denominator,
            });
            return;
        }

        let snap_bars = SNAP_THRESHOLD_BARS.min(SNAP_THRESHOLD_SECS * bars_per_sec);
        let (start_bar, bars_per_sample) = match self.last_end_bar {
            Some(prev_end) if (wall_bar - prev_end).abs() <= snap_bars => {
                // Keep bar strictly continuous from `prev_end` and slew rate
                // in wall-clock seconds so convergence is consistent across tempos.
                let err_secs = (wall_bar - prev_end) / bars_per_sec;
                let slew = (err_secs / PLL_TIME_CONSTANT_SECS).clamp(-MAX_PLL_SLEW, MAX_PLL_SLEW);
                (prev_end, nominal_bps * (1.0 + slew))
            }
            _ => (wall_bar, nominal_bps),
        };

        self.last_end_bar = Some(start_bar + num_frames as f64 * bars_per_sample);
        self.buffer = Some(SessionBufferSnapshot {
            start_bar,
            bars_per_sample,
            num_frames,
            tempo: cfg.tempo,
            numerator: cfg.numerator,
            denominator: cfg.denominator,
        });
    }

    /// Session bar position at callback frame `cb_frame`.
    #[inline]
    pub(crate) fn bar_at_frame(&self, cb_frame: usize) -> Option<f64> {
        let buf = self.buffer?;
        Some(buf.start_bar + cb_frame as f64 * buf.bars_per_sample)
    }

    /// External clock state for `ROOT_CLOCK` at callback frame `cb_frame`.
    #[inline]
    pub(crate) fn external_clock_at_frame(&self, cb_frame: usize) -> Option<ExternalClockState> {
        let buf = self.buffer?;
        let bar = buf.start_bar + cb_frame as f64 * buf.bars_per_sample;
        let (bar_phase, bar_index) = if !bar.is_finite() || bar < 0.0 {
            // Park at 0.0 during pre-origin lead-in so ROOT_CLOCK never
            // sawtooths through 0.89..0.99 before snapping back to bar 0.
            (0.0, Some(0))
        } else {
            let raw = bar.rem_euclid(1.0);
            let phase = if raw >= 1.0 || !raw.is_finite() {
                0.0
            } else {
                raw
            };
            (phase, Some(bar.floor().min(u64::MAX as f64) as u64))
        };
        Some(ExternalClockState {
            bar_phase,
            bpm: buf.tempo,
            bar_index,
            time_signature: Some((buf.numerator, buf.denominator)),
        })
    }

    /// Estimated samples after `cb_frame` until the timeline reaches `target_bar`.
    pub(crate) fn slots_until_bar(&self, target_bar: f64, cb_frame: usize) -> Option<usize> {
        if !target_bar.is_finite() {
            return None;
        }
        let buf = self.buffer?;
        let now_bar = buf.start_bar + cb_frame as f64 * buf.bars_per_sample;
        if now_bar >= target_bar {
            return Some(0);
        }
        let samples = ((target_bar - now_bar) / buf.bars_per_sample).ceil();
        if !samples.is_finite() || samples >= (usize::MAX as f64) {
            return None;
        }
        if samples <= 0.0 {
            return Some(0);
        }
        Some(samples as usize)
    }

    #[inline]
    pub(crate) fn request_start_at_bar(&mut self, target_bar: f64) {
        if target_bar.is_finite() {
            self.last_end_bar = None;
            self.pending_start_bar = Some(target_bar);
        }
    }

    #[inline]
    pub(crate) fn clear_pending_start(&mut self) {
        self.pending_start_bar = None;
    }

    /// Release a pending quantized start once this buffer's start has reached
    /// `target_bar`, so frame 0 begins at phase >= 0.0 without wrapping bar 0.
    pub(crate) fn check_pending_start_release(&mut self) -> bool {
        let Some(target) = self.pending_start_bar else {
            return false;
        };
        let Some(buf) = self.buffer else {
            return false;
        };
        if buf.start_bar >= target {
            self.pending_start_bar = None;
            // Seed `last_end_bar` for this releasing callback so callback #2
            // PLL-slews continuously from its end instead of snapping backwards.
            self.last_end_bar = Some(buf.start_bar + buf.num_frames as f64 * buf.bars_per_sample);
            true
        } else {
            false
        }
    }

    /// Publish session clock state into the lock-free transport meter.
    pub(crate) fn write_meter(&self, meter: &TransportMeter) {
        let Some(cfg) = self.config else {
            meter.write_session_clock(false, 0.0, false);
            return;
        };
        let bar = self.buffer.map(|b| b.start_bar).unwrap_or(cfg.origin_bar);
        meter.write_session_clock(true, bar, self.pending_start_bar.is_some());
        meter.write_tempo(cfg.tempo, cfg.numerator, cfg.denominator);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg_120_4_4(origin_ms: f64, origin_bar: f64) -> SessionClockConfig {
        SessionClockConfig {
            origin_ms,
            origin_bar,
            tempo: 120.0,
            numerator: 4,
            denominator: 4,
        }
    }

    #[test]
    fn bar_advances_linearly_with_time_and_samples() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(10_000.0, 4.0)));
        // At 120 BPM 4/4, 1 bar = 2000 ms. 1500 ms later = bar 4.75.
        clock.capture_buffer_state_at(11_500.0, 48_000.0, 256, true);
        let bar0 = clock.bar_at_frame(0).unwrap();
        assert!((bar0 - 4.75).abs() < 1e-9);
        // 48_000 samples = 1 second = 0.5 bars -> bar 5.25 (bar_index 5, phase 0.25).
        let ext = clock.external_clock_at_frame(48_000).unwrap();
        assert!((ext.bar_phase - 0.25).abs() < 1e-9);
        assert!((ext.bpm - 120.0).abs() < 1e-9);
        assert_eq!(ext.bar_index, Some(5));
        assert_eq!(ext.time_signature, Some((4, 4)));
    }

    #[test]
    fn non_4_4_time_signature_scales_bar_length() {
        let mut clock = SessionClockState::new();
        // 120 BPM 3/4: 3 quarter notes/bar = 1500 ms/bar.
        clock.install(Some(SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 120.0,
            numerator: 3,
            denominator: 4,
        }));
        clock.capture_buffer_state_at(1_500.0, 48_000.0, 256, true);
        assert!((clock.bar_at_frame(0).unwrap() - 1.0).abs() < 1e-9);
        assert_eq!(
            clock.external_clock_at_frame(0).unwrap().time_signature,
            Some((3, 4))
        );
    }

    #[test]
    fn pending_start_waits_until_buffer_start_reaches_target_bar() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(0.0, 0.0)));
        clock.request_start_at_bar(2.0);
        // Buffer starts at 1.999 bars (before 2.0) — must NOT release early and wrap bar 0.
        clock.capture_buffer_state_at(3_998.0, 48_000.0, 256, false);
        assert!(!clock.check_pending_start_release());
        // Next buffer starts at >= 2.0 bars — releases cleanly at phase >= 0.0.
        clock.capture_buffer_state_at(4_003.333, 48_000.0, 256, false);
        assert!(clock.check_pending_start_release());
        assert!(clock.external_clock_at_frame(0).unwrap().bar_phase < 0.05);
        // Cleared after release.
        assert!(!clock.check_pending_start_release());
    }

    #[test]
    fn stop_to_play_reanchor_does_not_fire_early_from_stale_pll_history() {
        let mut clock = SessionClockState::new();
        // Playing briefly near bar 0.05 before stopping.
        clock.install(Some(cfg_120_4_4(1_000.0, 0.0)));
        clock.capture_buffer_state_at(1_100.0, 48_000.0, 256, true);
        assert!(clock.bar_at_frame(0).unwrap() >= 0.049);

        // Stopped, then re-anchored to start at bar 0.0 at t = 1_320 ms (+220 ms lead).
        clock.install(Some(cfg_120_4_4(1_320.0, 0.0)));
        clock.request_start_at_bar(0.0);
        clock.capture_buffer_state_at(1_100.0, 48_000.0, 256, false);
        assert!(!clock.check_pending_start_release());
        assert!(clock.bar_at_frame(0).unwrap() < 0.0);

        clock.capture_buffer_state_at(1_325.0, 48_000.0, 256, false);
        assert!(clock.check_pending_start_release());
    }

    #[test]
    fn callback_jitter_never_steps_bar_backwards() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(0.0, 0.0)));
        // Callback 1: at 2000 ms (bar 1.0), 256 frames (~5.333 ms).
        clock.capture_buffer_state_at(2_000.0, 48_000.0, 256, true);
        let end_1 = clock.bar_at_frame(256).unwrap();
        // Callback 2 wakes 2 ms early (wall time 2003 ms < 2005.333 ms).
        clock.capture_buffer_state_at(2_003.0, 48_000.0, 256, true);
        let start_2 = clock.bar_at_frame(0).unwrap();
        assert!(
            start_2 >= end_1 - 1e-12,
            "bar stepped backwards: {start_2} < {end_1}"
        );
    }

    #[test]
    fn tiny_negative_bar_wraps_phase_strictly_below_one() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(0.0, -1e-17)));
        clock.capture_buffer_state_at(0.0, 48_000.0, 64, true);
        let ext = clock.external_clock_at_frame(0).unwrap();
        assert!(
            (0.0..1.0).contains(&ext.bar_phase),
            "phase out of [0, 1): {}",
            ext.bar_phase
        );
    }

    #[test]
    fn invalid_and_extreme_configs_disable_clock() {
        let mut clock = SessionClockState::new();
        for bad in [
            SessionClockConfig {
                origin_ms: 0.0,
                origin_bar: 0.0,
                tempo: 0.0,
                numerator: 4,
                denominator: 4,
            },
            SessionClockConfig {
                origin_ms: 0.0,
                origin_bar: 0.0,
                tempo: 1e308,
                numerator: 4,
                denominator: 4,
            },
            SessionClockConfig {
                origin_ms: f64::NAN,
                origin_bar: 0.0,
                tempo: 120.0,
                numerator: 4,
                denominator: 4,
            },
            SessionClockConfig {
                origin_ms: 0.0,
                origin_bar: 1e300,
                tempo: 120.0,
                numerator: 4,
                denominator: 4,
            },
            SessionClockConfig {
                origin_ms: 0.0,
                origin_bar: 0.0,
                tempo: 120.0,
                numerator: 0,
                denominator: 4,
            },
        ] {
            clock.install(Some(bad));
            assert!(!clock.is_active());
            assert!(clock.bar_at_frame(0).is_none());
        }
    }

    #[test]
    fn slots_until_bar_estimates_samples_and_rejects_overflow_and_nan() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(0.0, 0.0)));
        clock.capture_buffer_state_at(1_000.0, 48_000.0, 256, true); // bar 0.5
        // 0.5 bars left at 120 BPM 4/4 = 1 second = 48_000 samples.
        assert_eq!(clock.slots_until_bar(1.0, 0), Some(48_000));
        assert_eq!(clock.slots_until_bar(0.25, 0), Some(0));
        assert_eq!(clock.slots_until_bar(f64::NAN, 0), None);
        // Far-future bar overflows usize / f64 -> must return None (never Some(0) or usize::MAX).
        assert_eq!(clock.slots_until_bar(1e30, 0), None);
        assert_eq!(clock.slots_until_bar(f64::MAX, 0), None);
    }

    #[test]
    fn release_seeds_pll_so_second_callback_never_rewinds() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(0.0, 0.0)));
        clock.request_start_at_bar(2.0);
        // Release callback at t = 4002 ms (bar 2.001), 256 frames (~5.333 ms).
        clock.capture_buffer_state_at(4_002.0, 48_000.0, 256, false);
        assert!(clock.check_pending_start_release());
        let end_1 = clock.bar_at_frame(256).unwrap();
        // Callback 2 wakes early (4004 ms < 4007.333 ms) — must stay monotonic!
        clock.capture_buffer_state_at(4_004.0, 48_000.0, 256, true);
        let start_2 = clock.bar_at_frame(0).unwrap();
        assert!(
            start_2 >= end_1 - 1e-12,
            "second callback rewound: {start_2} < {end_1}"
        );
    }

    #[test]
    fn negative_pre_origin_bar_parks_phase_at_zero() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(1_000.0, 0.0)));
        clock.capture_buffer_state_at(800.0, 48_000.0, 256, false);
        let ext = clock.external_clock_at_frame(0).unwrap();
        assert_eq!(ext.bar_phase, 0.0);
        assert_eq!(ext.bar_index, Some(0));
    }
}
