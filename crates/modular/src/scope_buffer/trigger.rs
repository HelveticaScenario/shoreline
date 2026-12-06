//! Trigger modes, `SINGLE` hold state and
//! follower alignment to a group's master lane.

use super::{SCOPE_RING_CAPACITY, ScopeBuffer, TriggerCapture, TriggerRoleSync};
use modular_core::types::{ScopeBufferKey, ScopeMode};
use std::collections::HashMap;

#[inline]
pub(super) fn crossing_offset(prev: f32, cur: f32, threshold: f32) -> f32 {
    let rise = cur - prev;
    let frac = if rise > 0.0 {
        ((threshold - prev) / rise).clamp(0.0, 1.0)
    } else {
        1.0
    };
    1.0 - frac
}

impl ScopeBuffer {
    /// Update the trigger threshold voltage live (e.g. while dragging the
    /// trigger line in the editor) without resetting the scope or rebuilding
    /// the patch. Main thread only.
    pub(crate) fn set_trigger_threshold(&mut self, threshold_volts: f32) {
        if !threshold_volts.is_finite() {
            return;
        }
        self.trigger_level = threshold_volts;
        match self.trigger_mode {
            Some(ScopeMode::Single) => {
                if self.completed_capture.is_none() {
                    self.single_armed = true;
                }
            }
            Some(ScopeMode::Trig) => {
                self.pending_trigger = None;
                if !self.is_trigger_follower {
                    self.request_rescan(false);
                }
            }
            None => {}
        }
    }

    /// Switch acquisition mode (`"roll"`, `"trig"`, `"single"`) or re-arm a
    /// single-shot capture (`"arm"`). Never switches automatically. Main thread only.
    pub(crate) fn set_trigger_mode(&mut self, mode: &str) {
        self.apply_trigger_mode(mode, !self.is_trigger_follower);
    }

    pub(super) fn apply_trigger_mode(&mut self, mode: &str, allow_ring_scan: bool) {
        let was_frozen = self.frozen;
        match mode {
            "roll" => {
                self.rescan = None;
                self.trigger_mode = None;
                self.pending_trigger = None;
                self.completed_capture = None;
                self.single_armed = false;
                self.frozen = false;
                if was_frozen {
                    // Leaving a frozen single-shot starts a clean rolling trace
                    // so minutes-old frozen samples never splice onto the left.
                    self.clear_ring();
                }
            }
            "trig" => {
                self.trigger_mode = Some(ScopeMode::Trig);
                self.trigger_high = true;
                self.single_armed = false;
                self.pending_trigger = None;
                self.frozen = false;
                if was_frozen {
                    self.clear_ring();
                    self.completed_capture = None;
                } else if allow_ring_scan {
                    self.request_rescan(false);
                }
            }
            "single" | "arm" => {
                self.rescan = None;
                self.trigger_mode = Some(ScopeMode::Single);
                self.trigger_high = true;
                self.single_armed = true;
                self.pending_trigger = None;
                self.completed_capture = None;
                self.frozen = false;
                if was_frozen {
                    self.clear_ring();
                }
            }
            _ => {}
        }
    }

    /// Align this buffer as a trigger follower or standalone lane against a
    /// master's ring capture so switching `Trigger` source, threshold, mode,
    /// or timebase works immediately even while paused.
    pub(crate) fn sync_trigger_role_from_ring(&mut self, role: TriggerRoleSync) {
        match role {
            TriggerRoleSync::Follower(master_info) => {
                self.is_trigger_follower = true;
                if self.trigger_mode.is_none() {
                    return;
                }
                if self.trigger_mode == Some(ScopeMode::Single) {
                    self.pending_trigger = None;
                    match master_info {
                        Some((age_from_end, offset, valid_span))
                            if !self.frozen
                                && self.total_written >= age_from_end
                                && age_from_end <= SCOPE_RING_CAPACITY as u64 =>
                        {
                            self.single_armed = false;
                            let start_seq = self.total_written - age_from_end;
                            let valid_end =
                                valid_span.map(|span| (start_seq + span).min(self.total_written));
                            self.completed_capture = Some(TriggerCapture {
                                start_seq,
                                offset,
                                valid_end,
                            });
                            self.samples_since_capture = 0;
                        }
                        Some(_) => {
                            // Master is held while this follower was previously
                            // frozen on an unrelated capture: clear and hold empty.
                            self.single_armed = false;
                            self.completed_capture = None;
                        }
                        None => {
                            // Master is armed: re-arm follower and unfreeze if
                            // it had previously frozen on an independent capture.
                            self.single_armed = true;
                            self.completed_capture = None;
                            if self.frozen {
                                self.frozen = false;
                                self.clear_ring();
                            }
                        }
                    }
                    return;
                }
                self.pending_trigger = None;
                match master_info {
                    Some((age_from_end, offset, valid_span))
                        if self.total_written >= age_from_end
                            && age_from_end <= SCOPE_RING_CAPACITY as u64 =>
                    {
                        let start_seq = self.total_written - age_from_end;
                        let valid_end =
                            valid_span.map(|span| (start_seq + span).min(self.total_written));
                        self.completed_capture = Some(TriggerCapture {
                            start_seq,
                            offset,
                            valid_end,
                        });
                        self.samples_since_capture = 0;
                    }
                    _ => {
                        self.completed_capture = None;
                    }
                }
            }
            TriggerRoleSync::Standalone => {
                self.is_trigger_follower = false;
                if self.trigger_mode == Some(ScopeMode::Trig) {
                    self.pending_trigger = None;
                    self.request_rescan(false);
                }
            }
        }
    }

    /// Return `(age_from_end, trigger_offset, valid_span)` of this master
    /// lane's active capture, used to align follower lanes without touching
    /// `ROLL` or armed `SINGLE`. A `TRIG` master with no capture asks for a
    /// ring scan and reports none until it settles.
    pub(crate) fn latest_trigger_info(&mut self) -> Option<(u64, f32, Option<u64>)> {
        self.is_trigger_follower = false;
        let cap = match self.trigger_mode {
            None => return None,
            Some(ScopeMode::Single) => {
                if self.single_armed {
                    return None;
                }
                self.completed_capture.filter(|&c| self.capture_valid(c))?
            }
            Some(ScopeMode::Trig) => {
                let Some(cap) = self.completed_capture.filter(|&c| self.capture_valid(c)) else {
                    if self.rescan.is_none() {
                        self.request_rescan(false);
                    }
                    return None;
                };
                cap
            }
        };
        let age = self.total_written.saturating_sub(cap.start_seq);
        let valid_span = cap.valid_end.map(|end| end.saturating_sub(cap.start_seq));
        Some((age, cap.offset, valid_span))
    }

    #[inline]
    pub(super) fn is_held_single(&self) -> bool {
        self.trigger_mode == Some(ScopeMode::Single)
            && !self.single_armed
            && self.completed_capture.is_some()
    }

    #[inline]
    fn check_single_ring_full(&mut self) {
        if self.is_held_single()
            && let Some(cap) = self.completed_capture
            && self.total_written.saturating_sub(cap.start_seq) >= SCOPE_RING_CAPACITY as u64
        {
            self.frozen = true;
        }
    }

    /// Continue filling post-trigger history for a held `Single` shot until the
    /// 1 MiB ring fills, then freeze before `completed_capture.start_seq` could
    /// be overwritten. Returns `true` when the sample was consumed by held mode.
    #[inline]
    pub(super) fn push_held_single(&mut self, value: f32) -> bool {
        if !self.is_held_single() {
            return false;
        }
        self.append_sample(value);
        self.prev_value = value;
        self.check_single_ring_full();
        true
    }

    #[inline]
    pub(super) fn maybe_complete_pending(&mut self) {
        let target = self.capture_target_samples();
        if let Some(pending) = self.pending_trigger
            && self.total_written.saturating_sub(pending.start_seq) >= target
        {
            self.completed_capture = Some(pending);
            self.pending_trigger = None;
            self.samples_since_capture = 0;
            if self.trigger_mode == Some(ScopeMode::Single) {
                self.single_armed = false;
                self.check_single_ring_full();
            }
        }
    }

    /// True if `cap` is still intact (not overwritten) in `ring`.
    pub(super) fn capture_valid(&self, cap: TriggerCapture) -> bool {
        let age = self.total_written.saturating_sub(cap.start_seq);
        age <= SCOPE_RING_CAPACITY as u64
    }

    pub(super) fn capture_available_samples(&self, cap: TriggerCapture) -> usize {
        let end = cap.valid_end.unwrap_or(self.total_written);
        end.saturating_sub(cap.start_seq)
            .min(SCOPE_RING_CAPACITY as u64) as usize
    }
}

/// Align every follower lane in `keys` to `master_key`'s trigger crossing in
/// `scopes` (or switch all lanes to standalone triggering when `master_key` is
/// `None`).
pub(crate) fn align_group_followers(
    keys: &[ScopeBufferKey],
    master_key: Option<&ScopeBufferKey>,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) {
    if let Some(mk) = master_key {
        let master_info = scopes.get_mut(mk).and_then(|buf| buf.latest_trigger_info());
        for key in keys {
            if key == mk {
                continue;
            }
            if let Some(buf) = scopes.get_mut(key) {
                buf.sync_trigger_role_from_ring(TriggerRoleSync::Follower(master_info));
            }
        }
    } else {
        for key in keys {
            if let Some(buf) = scopes.get_mut(key) {
                buf.sync_trigger_role_from_ring(TriggerRoleSync::Standalone);
            }
        }
    }
}
