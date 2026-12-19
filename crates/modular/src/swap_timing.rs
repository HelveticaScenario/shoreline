//! When a queued update swaps in: the slot its trigger or target bar fires
//! on, and how many samples its closing gates are told remain.
//!
//! An `at_bar` target counts bars on the active session clock, or, without
//! one, ROOT_CLOCK's bar position (completed bars plus phase, the transport's
//! `bar + barPhase`).

use modular_core::types::{Message, ROOT_CLOCK_ID};

use super::{AudioProcessor, CLOSING_GATE_NOTICE_SECONDS, message_closing_gates};
use crate::commands::QueuedTrigger;

impl AudioProcessor {
    /// ROOT_CLOCK's bar position at `slot`, once filled there.
    fn bar_position(&self, slot: usize) -> Option<f64> {
        let clock = self.patch.sampleables.get(&*ROOT_CLOCK_ID)?;
        Some(clock.get_value_at_f64("playhead", 0, slot))
    }

    /// A solo `at_bar` target ROOT_CLOCK already passed waits for the next
    /// beat instead. Called as the update arrives, so a target the scan later
    /// finds reached was crossed while it waited.
    pub(super) fn settle_passed_bar(&self, trigger: &mut QueuedTrigger, at_bar: &mut Option<f64>) {
        if self.external_clock.is_session_active() {
            return;
        }
        let Some(target_bar) = *at_bar else {
            return;
        };
        let passed = !target_bar.is_finite()
            || self
                .block_pos
                .checked_sub(1)
                .and_then(|last| self.bar_position(last))
                .is_some_and(|bar| bar >= target_bar);
        if passed {
            *at_bar = None;
            *trigger = QueuedTrigger::NextBeat;
        }
    }

    /// The first slot in `[from, end)` at which a swap waiting on `trigger`
    /// fires, or on reaching `at_bar`. An `Immediate` swap, a session target
    /// already passed and a patch without ROOT_CLOCK fire at `from`. With
    /// `fill_clock`, ROOT_CLOCK is stepped through each slot the scan passes,
    /// and the scan stops filling the moment the swap fires; without it the
    /// scan reads slots already filled.
    pub(super) fn scan_for_swap(
        &self,
        trigger: &QueuedTrigger,
        at_bar: Option<f64>,
        from: usize,
        end: usize,
        written_at_call: usize,
        fill_clock: bool,
    ) -> Option<usize> {
        let root_clock = self.patch.sampleables.get(&*ROOT_CLOCK_ID);
        let step = |i: usize| {
            if fill_clock && let Some(clock) = root_clock {
                self.step_root_clock(clock.as_ref(), i, written_at_call + (i - from));
            }
        };
        if let Some(target_bar) = at_bar
            && self.external_clock.is_session_active()
        {
            if !target_bar.is_finite() {
                return Some(from);
            }
            for i in from..end {
                let reached = self
                    .external_clock
                    .session_bar_at_frame(written_at_call + (i - from))
                    .is_none_or(|bar| bar >= target_bar);
                // Return BEFORE stepping ROOT_CLOCK at the swap slot so the
                // incoming patch's post-swap eager-fill steps slot `i` once.
                if reached {
                    return Some(i);
                }
                step(i);
            }
            return None;
        }
        let Some(root_clock) = root_clock else {
            return Some(from);
        };
        if let Some(target_bar) = at_bar {
            for i in from..end {
                step(i);
                if root_clock.get_value_at_f64("playhead", 0, i) >= target_bar {
                    return Some(i);
                }
            }
            return None;
        }
        let port = match trigger {
            QueuedTrigger::Immediate => return Some(from),
            QueuedTrigger::NextBar => "barTrigger",
            QueuedTrigger::NextBeat => "beatTrigger",
        };
        for i in from..end {
            step(i);
            if root_clock.get_value_at(port, 0, i) >= 1.0 {
                return Some(i);
            }
        }
        None
    }

    /// Tells the gates the queued update closes how many samples of the
    /// playing patch remain from slot `from`, so they fade to land shut on
    /// the swap: exactly when the scan found its slot (`trigger`), else as
    /// the active session clock or ROOT_CLOCK predicts from `scanned_to - 1`.
    pub(super) fn announce_closing_gates(
        &self,
        from: usize,
        trigger: Option<usize>,
        scanned_to: usize,
        written_at_call: usize,
    ) {
        debug_assert!(scanned_to > from);
        let Some((update, trigger_kind)) = self.queued_update.as_ref() else {
            return;
        };
        if update.closing_gates.is_empty() || self.is_stopped() {
            return;
        }
        let samples = match trigger {
            Some(slot) => slot - from,
            None => {
                let last = scanned_to - 1;
                let ahead = if let Some(target_bar) = update.at_bar {
                    if self.external_clock.is_session_active() {
                        let cb_frame = written_at_call + (last - from);
                        self.external_clock
                            .slots_until_session_bar(target_bar, cb_frame)
                    } else {
                        self.slots_to_bar(target_bar, last)
                    }
                } else {
                    let period = match trigger_kind {
                        QueuedTrigger::Immediate => return,
                        QueuedTrigger::NextBar => 1.0,
                        QueuedTrigger::NextBeat => {
                            1.0 / self.transport_meter.snapshot().time_sig_numerator.max(1) as f64
                        }
                    };
                    self.slots_to_next_boundary(period, last)
                };
                let Some(ahead) = ahead else {
                    return;
                };
                (last - from).saturating_add(ahead)
            }
        };
        if samples == 0 || samples as f32 > CLOSING_GATE_NOTICE_SECONDS * self.sample_rate {
            return;
        }
        message_closing_gates(
            &self.patch,
            update,
            |gate| !gate.released,
            &Message::CloseGate(Some(samples as u32)),
        );
    }

    /// ROOT_CLOCK's bar position at `slot` and the bars it advances per
    /// sample at its tempo there.
    fn bar_motion(&self, slot: usize) -> Option<(f64, f64)> {
        let clock = self.patch.sampleables.get(&*ROOT_CLOCK_ID)?;
        let position = clock.get_value_at_f64("playhead", 0, slot);
        let tempo = clock.get_value_at("tempo", 0, slot) as f64;
        let quarters_per_bar = clock.get_value_at("barLength", 0, slot) as f64;
        let bars_per_sample = tempo / 60.0 / quarters_per_bar / self.sample_rate as f64;
        (bars_per_sample > 0.0 && bars_per_sample.is_finite())
            .then_some((position, bars_per_sample))
    }

    /// Slots after `slot` until ROOT_CLOCK next crosses a multiple of
    /// `period` bars, from its phase and tempo at `slot`: the slot its bar
    /// (period 1) or beat trigger fires on, give or take a sample.
    fn slots_to_next_boundary(&self, period: f64, slot: usize) -> Option<usize> {
        let (position, bars_per_sample) = self.bar_motion(slot)?;
        let left = period - position.fract() % period;
        Some((left / bars_per_sample).ceil().max(1.0) as usize)
    }

    /// Slots after `slot` until ROOT_CLOCK's bar position reaches
    /// `target_bar` at its tempo there.
    fn slots_to_bar(&self, target_bar: f64, slot: usize) -> Option<usize> {
        let (position, bars_per_sample) = self.bar_motion(slot)?;
        let left = target_bar - position;
        (left > 0.0).then(|| (left / bars_per_sample).ceil().max(1.0) as usize)
    }
}
