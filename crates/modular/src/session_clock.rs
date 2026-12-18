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
///
/// Optional `next_*` fields schedule a deferred tempo / time-signature change
/// that takes effect seamlessly at `next_origin_bar` (e.g. the `at_bar` of a
/// queued `NextBar` patch update) so tempo never jumps prematurely.
#[napi(object)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SessionClockConfig {
    pub origin_ms: f64,
    pub origin_bar: f64,
    pub tempo: f64,
    pub numerator: u32,
    pub denominator: u32,
    pub next_origin_bar: Option<f64>,
    pub next_tempo: Option<f64>,
    pub next_numerator: Option<u32>,
    pub next_denominator: Option<u32>,
    /// When `Some(true)`, switching onto the deferred segment at `next_origin_bar`
    /// restarts external bar phase and bar index at 0 (used on quantized buffer switches).
    pub next_reset_bar: Option<bool>,
}

#[inline]
fn quarters_per_bar_of(numerator: u32, denominator: u32) -> f64 {
    numerator.max(1) as f64 * 4.0 / denominator.max(1) as f64
}

#[inline]
fn is_valid_rate(tempo: f64, numerator: u32, denominator: u32) -> bool {
    if !(tempo.is_finite()
        && (1.0..=999.0).contains(&tempo)
        && (1..=64).contains(&numerator)
        && (1..=64).contains(&denominator))
    {
        return false;
    }
    let bars_per_ms = (tempo / 60_000.0) / quarters_per_bar_of(numerator, denominator);
    bars_per_ms.is_finite() && bars_per_ms > 0.0
}

impl SessionClockConfig {
    pub(crate) fn is_valid(&self) -> bool {
        self.origin_ms.is_finite()
            && self.origin_bar.is_finite()
            && self.origin_bar.abs() <= 1e9
            && is_valid_rate(self.tempo, self.numerator, self.denominator)
    }

    /// Length of one bar in quarter notes for the primary segment.
    #[inline]
    fn quarters_per_bar(&self) -> f64 {
        quarters_per_bar_of(self.numerator, self.denominator)
    }

    /// If a valid deferred tempo/time-signature change is scheduled, returns
    /// `(change_ms, next_origin_bar, next_tempo, next_numerator, next_denominator)`.
    #[inline]
    fn pending_change(&self) -> Option<(f64, f64, f64, u32, u32)> {
        let next_bar = self.next_origin_bar?;
        let next_tempo = self.next_tempo?;
        let next_num = self.next_numerator?;
        let next_den = self.next_denominator?;
        if !(next_bar.is_finite()
            && next_bar.abs() <= 1e9
            && next_bar >= self.origin_bar
            && is_valid_rate(next_tempo, next_num, next_den))
        {
            return None;
        }
        let old_bars_per_ms = (self.tempo / 60_000.0) / self.quarters_per_bar();
        let change_ms = self.origin_ms + (next_bar - self.origin_bar) / old_bars_per_ms;
        change_ms
            .is_finite()
            .then_some((change_ms, next_bar, next_tempo, next_num, next_den))
    }

    /// Active `(bar, tempo, numerator, denominator)` at `now_ms`, honoring any
    /// deferred change scheduled at `next_origin_bar`.
    #[inline]
    pub(crate) fn segment_at_ms(&self, now_ms: f64) -> (f64, f64, u32, u32) {
        if let Some((change_ms, next_bar, next_tempo, next_num, next_den)) = self.pending_change()
            && now_ms >= change_ms
        {
            let bars_per_ms = (next_tempo / 60_000.0) / quarters_per_bar_of(next_num, next_den);
            return (
                next_bar + (now_ms - change_ms) * bars_per_ms,
                next_tempo,
                next_num,
                next_den,
            );
        }
        let bars_per_ms = (self.tempo / 60_000.0) / self.quarters_per_bar();
        (
            self.origin_bar + (now_ms - self.origin_ms) * bars_per_ms,
            self.tempo,
            self.numerator,
            self.denominator,
        )
    }

    /// Bar position at `now_ms`.
    #[inline]
    #[cfg(test)]
    pub(crate) fn bar_at_ms(&self, now_ms: f64) -> f64 {
        self.segment_at_ms(now_ms).0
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
    /// When `Some(origin)`, external bar phase & bar index subtract `origin`
    /// once `bar >= origin`, restarting transport at bar 0 on quantized buffer switches.
    reset_at_bar: Option<f64>,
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
                // slews smoothly; adjust or clear it across transport resets.
                match self.config {
                    None => {
                        self.last_end_bar = None;
                    }
                    Some(prev) => {
                        if prev.next_reset_bar == Some(true)
                            && valid.next_reset_bar != Some(true)
                            && let Some(reset_bar) = prev.next_origin_bar
                            && valid.origin_bar == 0.0
                        {
                            // Settled post-switch config: shift `last_end_bar` into the
                            // reset bar coordinates so PLL continuity stays seamless.
                            if let Some(end) = self.last_end_bar {
                                self.last_end_bar = if end >= reset_bar {
                                    Some(end - reset_bar)
                                } else {
                                    None
                                };
                            }
                        } else if valid.origin_bar == 0.0
                            && valid.next_origin_bar.is_none()
                            && (prev.origin_bar != 0.0
                                || (valid.origin_ms - prev.origin_ms).abs() > 100.0)
                        {
                            // Fresh transport restart (e.g. immediate buffer switch):
                            // drop prior PLL history so we snap cleanly to bar 0.
                            self.last_end_bar = None;
                        }
                    }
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
        let (wall_bar, tempo, numerator, denominator) = cfg.segment_at_ms(now_ms);
        let bars_per_sec = (tempo / 60.0) / quarters_per_bar_of(numerator, denominator);
        let nominal_bps = bars_per_sec / (sample_rate as f64).max(1.0);
        if !(wall_bar.is_finite()
            && bars_per_sec.is_finite()
            && bars_per_sec > 0.0
            && nominal_bps.is_finite()
            && nominal_bps > 0.0)
        {
            self.buffer = None;
            return;
        }

        let reset_at_bar = if cfg.next_reset_bar == Some(true) {
            cfg.pending_change().map(|(_, next_bar, ..)| next_bar)
        } else {
            None
        };

        if !is_playing {
            self.last_end_bar = None;
            self.buffer = Some(SessionBufferSnapshot {
                start_bar: wall_bar,
                bars_per_sample: nominal_bps,
                num_frames,
                tempo,
                numerator,
                denominator,
                reset_at_bar,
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
            tempo,
            numerator,
            denominator,
            reset_at_bar,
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
        let raw_bar = buf.start_bar + cb_frame as f64 * buf.bars_per_sample;
        let bar = match buf.reset_at_bar {
            Some(reset_bar) if raw_bar >= reset_bar => raw_bar - reset_bar,
            _ => raw_bar,
        };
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
        let raw_bar = self.buffer.map(|b| b.start_bar).unwrap_or(cfg.origin_bar);
        let bar = match self.buffer.and_then(|b| b.reset_at_bar) {
            Some(reset_bar) if raw_bar >= reset_bar => raw_bar - reset_bar,
            _ => raw_bar,
        };
        let (tempo, numerator, denominator) = self
            .buffer
            .map(|b| (b.tempo, b.numerator, b.denominator))
            .unwrap_or((cfg.tempo, cfg.numerator, cfg.denominator));
        meter.write_session_clock(true, bar, self.pending_start_bar.is_some());
        meter.write_tempo(tempo, numerator, denominator);
    }
}

#[cfg(test)]
#[path = "session_clock_tests.rs"]
mod tests;
