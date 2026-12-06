//! Trigger modes, deferred ring scans for crossings, `SINGLE` hold state and
//! follower alignment to a group's master lane.

use super::{
    MIN_ACTIVE_SPAN, Rescan, SCOPE_RING_CAPACITY, SCOPE_RING_MASK, ScopeBuffer, TriggerCapture,
    TriggerRoleSync,
};
use modular_core::types::{ScopeBufferKey, ScopeMode};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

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

    /// Ask for a scan of the ring for the latest crossing of the trigger
    /// level. A main-thread control never scans under the scope lock: the
    /// request settles through [`ScanJob`] against a copy of the ring.
    /// `widen` keeps the current capture unless the scan finds a longer one.
    pub(super) fn request_rescan(&mut self, widen: bool) {
        static NEXT_EPOCH: AtomicU64 = AtomicU64::new(1);
        self.rescan = Some(Rescan {
            epoch: NEXT_EPOCH.fetch_add(1, Ordering::Relaxed),
            widen,
            before: self.completed_capture,
        });
    }

    /// The scan this buffer is waiting on, read under the scope lock.
    pub(crate) fn rescan_job(&self) -> Option<ScanJob> {
        Some(ScanJob {
            rescan: self.rescan?,
            ring_id: self.ring_id,
            threshold: self.trigger_level,
            total_written: self.total_written,
            continuous_start: self.continuous_start,
            span: (self.env_max - self.env_min).max(0.0),
            target: self.capture_target_samples(),
        })
    }

    /// Take the result of `job`. It lands only while the buffer still waits
    /// on that very request over the same unbroken ring, and never replaces
    /// a capture the audio thread completed since.
    pub(crate) fn finish_rescan(&mut self, job: &ScanJob, found: Option<TriggerCapture>) {
        if self.rescan.map(|r| r.epoch) != Some(job.rescan.epoch)
            || self.ring_id != job.ring_id
            || self.continuous_start != job.continuous_start
        {
            return;
        }
        self.rescan = None;
        if self.trigger_mode != Some(ScopeMode::Trig) || self.is_trigger_follower {
            return;
        }
        let found = found.filter(|&c| self.capture_valid(c));
        let take = if job.rescan.widen {
            let current = self
                .completed_capture
                .filter(|&c| self.capture_valid(c))
                .map_or(0, |c| self.capture_available_samples(c));
            found.is_some_and(|c| self.capture_available_samples(c) > current)
        } else {
            self.completed_capture == job.rescan.before
        };
        if take {
            self.completed_capture = found;
            if found.is_some() {
                self.samples_since_capture = 0;
            }
        }
    }

    /// Settle a pending scan against this buffer's own ring.
    #[cfg(test)]
    pub(crate) fn settle_rescan(&mut self) {
        if let Some(job) = self.rescan_job() {
            let found = scan_for_trigger(&self.ring, &job);
            self.finish_rescan(&job, found);
        }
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

/// A trigger scan a control asked for: the threshold and the shape of the
/// ring when it was read under the scope lock.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ScanJob {
    rescan: Rescan,
    pub(crate) ring_id: u64,
    threshold: f32,
    total_written: u64,
    continuous_start: u64,
    span: f32,
    target: u64,
}

/// Scan `ring` (a scope ring or a synced copy of one) for a rising crossing
/// of `job.threshold`:
/// 1. Prefer the most recent crossing with a full `job.target` post-trigger span.
/// 2. If the ring holds fewer than that (or no full-window crossing exists),
///    return the earliest crossing in the ring so partial data displays as
///    much post-trigger signal as available.
pub(crate) fn scan_for_trigger(ring: &[f32], job: &ScanJob) -> Option<TriggerCapture> {
    let threshold = job.threshold;
    let available = job
        .total_written
        .saturating_sub(job.continuous_start)
        .min(SCOPE_RING_CAPACITY as u64);
    if available < 3 || job.span < MIN_ACTIVE_SPAN {
        return None;
    }
    let earliest = job.total_written - available;
    let hyst = (job.span * 0.04).clamp(0.005, 0.05);
    let at = |s: u64| ring[(s as usize) & SCOPE_RING_MASK];
    let check_crossing = |s: u64| -> Option<TriggerCapture> {
        let cur = at(s);
        let prev = at(s - 1);
        if prev.is_finite() && cur.is_finite() && prev <= threshold && cur > threshold {
            let mut armed = prev < threshold - hyst;
            if !armed {
                let mut k = s - 1;
                let floor = earliest.max(s.saturating_sub(4096));
                while k > floor {
                    k -= 1;
                    let v = at(k);
                    if !v.is_finite() {
                        break;
                    }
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
                return Some(TriggerCapture {
                    start_seq: s,
                    offset: crossing_offset(prev, cur, threshold),
                    valid_end: None,
                });
            }
        }
        None
    };

    let full_start = job.total_written.saturating_sub(job.target);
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
    (scan_from..job.total_written).find_map(check_crossing)
}

/// Settle the scans controls asked of `keys`' buffers against their own
/// rings, re-aligning followers to `master` after each round.
#[cfg(test)]
pub(crate) fn settle_rescans_in_place(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) {
    for _ in 0..3 {
        let pending: Vec<&ScopeBufferKey> = keys
            .iter()
            .filter(|k| scopes.get(*k).is_some_and(|b| b.rescan.is_some()))
            .collect();
        if pending.is_empty() {
            return;
        }
        for key in pending {
            if let Some(buf) = scopes.get_mut(key) {
                buf.settle_rescan();
            }
        }
        if master.is_some() {
            align_group_followers(keys, master, scopes);
        }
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
