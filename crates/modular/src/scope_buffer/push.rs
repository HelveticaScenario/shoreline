//! Audio-thread sample ingestion for standalone, master and follower lanes.

use super::trigger::crossing_offset;
use super::{MIN_ACTIVE_SPAN, MasterStep, SCOPE_RING_MASK, ScopeBuffer, TriggerCapture};
use modular_core::types::ScopeMode;

impl ScopeBuffer {
    pub(crate) fn push(&mut self, value: f32) {
        let _ = self.push_as_master(value);
    }

    /// Push one sample and report the sample-exact trigger/capture step so
    /// phase-aligned follower lanes in the same scope group can mirror it.
    pub(crate) fn push_as_master(&mut self, value: f32) -> MasterStep {
        self.is_trigger_follower = false;
        if self.ring.is_empty() {
            return MasterStep::Waiting;
        }
        if self.frozen {
            return MasterStep::Frozen;
        }
        if self.push_held_single(value) {
            // Return `Held` even on the exact sample that fills the 1 MiB ring
            // so followers append that same final sample and freeze in lockstep.
            return MasterStep::Held;
        }

        self.samples_since_capture = self.samples_since_capture.saturating_add(1);
        self.update_analysis(value);
        let seq = self.append_sample(value);

        let mut triggered_offset: Option<f32> = None;
        if !value.is_finite() {
            self.awaiting_seed = true;
        } else {
            match self.trigger_mode {
                None => {
                    self.pending_trigger = None;
                }
                Some(mode) => {
                    let seeding = std::mem::take(&mut self.awaiting_seed);
                    let span = (self.env_max - self.env_min).max(0.0);
                    let threshold = self.trigger_level;
                    let hyst = (span * 0.04).clamp(0.005, 0.05);

                    // Hysteresis arms below `threshold - hyst`, then fires on the
                    // exact rising crossing of `threshold` so sample 0 aligns
                    // directly with the trigger line.
                    let mut edge = false;
                    if self.trigger_high {
                        if value < threshold - hyst {
                            self.trigger_high = false;
                        }
                    } else if self.prev_value.is_finite()
                        && self.prev_value <= threshold
                        && value > threshold
                    {
                        self.trigger_high = true;
                        edge = true;
                    }

                    let armed = mode != ScopeMode::Single || self.single_armed;
                    if armed
                        && self.pending_trigger.is_none()
                        && edge
                        && !seeding
                        && span >= MIN_ACTIVE_SPAN
                    {
                        let off = crossing_offset(self.prev_value, value, threshold);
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
        }

        let step = if let Some(trigger_offset) = triggered_offset {
            MasterStep::Triggered { trigger_offset }
        } else if self.trigger_mode.is_none() {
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
        if self.ring.is_empty() {
            return;
        }
        if matches!(step, MasterStep::Frozen) || self.frozen {
            self.frozen = true;
            return;
        }
        if self.push_held_single(value) {
            return;
        }

        self.samples_since_capture = self.samples_since_capture.saturating_add(1);
        self.update_analysis(value);
        let seq = self.append_sample(value);

        match step {
            MasterStep::Rolling | MasterStep::Waiting => {
                self.pending_trigger = None;
            }
            MasterStep::Triggered { trigger_offset } => {
                self.pending_trigger = Some(TriggerCapture {
                    start_seq: seq,
                    offset: trigger_offset,
                    valid_end: None,
                });
            }
            MasterStep::Recording | MasterStep::Held => {}
            MasterStep::Frozen => unreachable!("handled by early return above"),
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
        if self.frozen || self.ring.is_empty() {
            return;
        }
        if self.trigger_mode.is_some() {
            for i in range {
                self.push(sample(i));
            }
            return;
        }
        if range.is_empty() {
            return;
        }
        self.is_trigger_follower = false;
        self.pending_trigger = None;
        let mut seq = self.total_written;
        let mut last = self.prev_value;
        for i in range {
            let v = sample(i);
            self.samples_since_capture = self.samples_since_capture.saturating_add(1);
            self.update_analysis(v);
            self.ring[(seq as usize) & SCOPE_RING_MASK] = v;
            seq += 1;
            last = v;
        }
        self.total_written = seq;
        self.prev_value = last;
    }
}
