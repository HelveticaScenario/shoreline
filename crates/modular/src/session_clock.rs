//! Networked session clock for synced multiplayer playback.
//!
//! Maps wall-clock time (`UNIX_EPOCH` ms, offset-adjusted per peer by the
//! session layer) onto a shared linear bar timeline. All operations on
//! [`SessionClockState`] are allocation-free and audio-thread safe.

use std::time::{SystemTime, UNIX_EPOCH};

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
    fn is_valid(&self) -> bool {
        self.origin_ms.is_finite()
            && self.origin_bar.is_finite()
            && self.tempo.is_finite()
            && self.tempo > 0.0
            && self.numerator >= 1
            && self.denominator >= 1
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
    fn bars_per_sample(&self, sample_rate: f32) -> f64 {
        let sr = (sample_rate as f64).max(1.0);
        (self.tempo / 60.0) / (self.quarters_per_bar() * sr)
    }
}

/// Per-buffer snapshot captured once at the start of an audio callback.
#[derive(Debug, Clone, Copy)]
struct SessionBufferSnapshot {
    start_bar: f64,
    bars_per_sample: f64,
    tempo: f64,
}

/// Audio-thread state for the networked session clock.
pub(crate) struct SessionClockState {
    config: Option<SessionClockConfig>,
    buffer: Option<SessionBufferSnapshot>,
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
            pending_start_bar: None,
        }
    }

    #[inline]
    pub(crate) fn is_active(&self) -> bool {
        self.config.is_some()
    }

    /// Install or clear the session clock configuration. Invalid configs clear
    /// the clock instead of poisoning phase math with NaN.
    pub(crate) fn install(&mut self, config: Option<SessionClockConfig>) {
        match config.filter(SessionClockConfig::is_valid) {
            Some(valid) => {
                self.config = Some(valid);
            }
            None => {
                self.config = None;
                self.buffer = None;
                self.pending_start_bar = None;
            }
        }
    }

    /// Capture the session bar anchor once at the start of an audio callback.
    pub(crate) fn capture_buffer_state(&mut self, sample_rate: f32) {
        if self.config.is_some() {
            self.capture_buffer_state_at(now_unix_ms(), sample_rate);
        } else {
            self.buffer = None;
        }
    }

    pub(crate) fn capture_buffer_state_at(&mut self, now_ms: f64, sample_rate: f32) {
        self.buffer = self.config.map(|cfg| SessionBufferSnapshot {
            start_bar: cfg.bar_at_ms(now_ms),
            bars_per_sample: cfg.bars_per_sample(sample_rate),
            tempo: cfg.tempo,
        });
    }

    /// Session bar position at callback frame `cb_frame`.
    #[inline]
    pub(crate) fn bar_at_frame(&self, cb_frame: usize) -> Option<f64> {
        let buf = self.buffer?;
        Some(buf.start_bar + cb_frame as f64 * buf.bars_per_sample)
    }

    /// `(bar_phase_0_to_1, tempo)` for `ROOT_CLOCK` external sync at `cb_frame`.
    #[inline]
    pub(crate) fn phase_at_frame(&self, cb_frame: usize) -> Option<(f64, f64)> {
        let buf = self.buffer?;
        let bar = buf.start_bar + cb_frame as f64 * buf.bars_per_sample;
        Some((bar.rem_euclid(1.0), buf.tempo))
    }

    #[inline]
    pub(crate) fn request_start_at_bar(&mut self, target_bar: f64) {
        self.pending_start_bar = Some(target_bar);
    }

    #[inline]
    pub(crate) fn clear_pending_start(&mut self) {
        self.pending_start_bar = None;
    }

    /// Release a pending quantized start once this buffer reaches `target_bar`.
    pub(crate) fn check_pending_start_release(&mut self, num_frames: usize) -> bool {
        let Some(target) = self.pending_start_bar else {
            return false;
        };
        let Some(buf) = self.buffer else {
            self.pending_start_bar = None;
            return true;
        };
        let end_bar = buf.start_bar + num_frames as f64 * buf.bars_per_sample;
        if end_bar >= target {
            self.pending_start_bar = None;
            true
        } else {
            false
        }
    }

    /// Publish session clock state into the lock-free transport meter.
    pub(crate) fn write_meter(&self, meter: &TransportMeter) {
        let active = self.config.is_some();
        let bar = self.buffer.map(|b| b.start_bar).unwrap_or(0.0);
        meter.write_session_clock(active, bar, self.pending_start_bar.is_some());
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
        clock.capture_buffer_state_at(11_500.0, 48_000.0);
        let bar0 = clock.bar_at_frame(0).unwrap();
        assert!((bar0 - 4.75).abs() < 1e-9);
        // 48_000 samples = 1 second = 0.5 bars → bar 5.25 (phase 0.25).
        let (phase, tempo) = clock.phase_at_frame(48_000).unwrap();
        assert!((phase - 0.25).abs() < 1e-9);
        assert!((tempo - 120.0).abs() < 1e-9);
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
        clock.capture_buffer_state_at(1_500.0, 48_000.0);
        assert!((clock.bar_at_frame(0).unwrap() - 1.0).abs() < 1e-9);
    }

    #[test]
    fn pending_start_releases_on_target_bar() {
        let mut clock = SessionClockState::new();
        clock.install(Some(cfg_120_4_4(0.0, 0.0)));
        clock.request_start_at_bar(2.0);
        // 1.99 bars — 256 samples at 48kHz is ~0.00267 bars, still before 2.0.
        clock.capture_buffer_state_at(3_980.0, 48_000.0);
        assert!(!clock.check_pending_start_release(256));
        // 1.999 bars — 256 samples crosses 2.0.
        clock.capture_buffer_state_at(3_998.0, 48_000.0);
        assert!(clock.check_pending_start_release(256));
        // Cleared after release.
        assert!(!clock.check_pending_start_release(256));
    }

    #[test]
    fn invalid_config_disables_clock() {
        let mut clock = SessionClockState::new();
        clock.install(Some(SessionClockConfig {
            origin_ms: 0.0,
            origin_bar: 0.0,
            tempo: 0.0,
            numerator: 4,
            denominator: 4,
        }));
        assert!(!clock.is_active());
        assert!(clock.bar_at_frame(0).is_none());
    }
}
