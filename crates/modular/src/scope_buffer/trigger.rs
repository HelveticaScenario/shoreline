//! Trigger modes, `SINGLE` hold state, off-lock ring scans, and follower
//! alignment to a group's master lane.

use super::{MIN_ACTIVE_SPAN, SCOPE_RING_CAPACITY, SCOPE_RING_MASK, ScopeBuffer, TriggerCapture};
use modular_core::types::{ScopeBufferKey, ScopeMode};
use std::collections::HashMap;

/// A capture located by its distance from the end of the ring it sits in, so
/// a follower can place it at the same moment on its own ring.
#[derive(Clone, Copy)]
struct CaptureAge {
    age_from_end: u64,
    offset: f32,
    valid_span: Option<u64>,
}

/// A group master's trigger state, read to align its followers.
#[derive(Clone, Copy)]
struct MasterCapture {
    /// The held shot in `SINGLE`, or the latest valid capture in `TRIG`.
    completed: Option<CaptureAge>,
    /// The shot the master is still recording.
    pending: Option<CaptureAge>,
    /// The master's ring stopped when its held `SINGLE` shot filled it.
    frozen: bool,
}

/// A trigger scan requested by a main-thread control: snapshot of the trigger
/// threshold and ring bounds taken under the scope lock, executed off-lock on
/// a ring mirror.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ScanJob {
    pub(crate) ring_id: u64,
    /// Keep the current capture unless the scan finds one spanning more.
    pub(crate) widen: bool,
    /// The completed capture when the scan was asked for.
    before: Option<TriggerCapture>,
    threshold: f32,
    total_written: u64,
    continuous_start: u64,
    span: f32,
    target: u64,
}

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

impl ScopeBuffer {
    pub(crate) fn scan_job(&self, widen: bool) -> ScanJob {
        ScanJob {
            ring_id: self.ring_id,
            widen,
            before: self.completed_capture,
            threshold: self.trigger_level,
            total_written: self.total_written,
            continuous_start: self.continuous_start,
            span: self.analysis.span(),
            target: self.capture_target_samples(),
        }
    }

    /// Apply the result of an off-lock [`ScanJob`]. Ignored if the ring reset,
    /// gapped, changed mode/threshold, or if the audio thread completed a newer
    /// capture in the meantime.
    pub(crate) fn finish_scan(&mut self, job: &ScanJob, found: Option<TriggerCapture>) {
        if self.ring_id != job.ring_id
            || self.continuous_start != job.continuous_start
            || self.trigger_mode != Some(ScopeMode::Trig)
            || self.is_trigger_follower
            || (self.trigger_level - job.threshold).abs() > 1e-6
        {
            return;
        }
        let found = found.filter(|&c| self.capture_valid(c));
        let take = if job.widen {
            let current = self
                .completed_capture
                .filter(|&c| self.capture_valid(c))
                .map_or(0, |c| self.capture_available_samples(c));
            found.is_some_and(|c| self.capture_available_samples(c) > current)
        } else {
            self.completed_capture == job.before
        };
        if take {
            self.completed_capture = found;
            if found.is_some() {
                self.samples_since_capture = 0;
            }
        }
    }

    /// Settle a scan job against this buffer's own ring.
    #[cfg(test)]
    pub(crate) fn settle_scan(&mut self, job: Option<ScanJob>) {
        if let Some(job) = job {
            let found = scan_for_trigger(&self.ring, &job);
            self.finish_scan(&job, found);
        }
    }

    /// Update the trigger threshold voltage live (e.g. while dragging the
    /// trigger line in the editor) without resetting the scope or rebuilding
    /// the patch. Main thread only.
    pub(crate) fn set_trigger_threshold(&mut self, threshold_volts: f32) -> Option<ScanJob> {
        if !threshold_volts.is_finite() {
            return None;
        }
        self.trigger_level = threshold_volts;
        match self.trigger_mode {
            Some(ScopeMode::Single) => {
                if self.completed_capture.is_none() {
                    self.single_armed = true;
                }
                None
            }
            Some(ScopeMode::Trig) => {
                self.pending_trigger = None;
                (!self.is_trigger_follower).then(|| self.scan_job(false))
            }
            None => None,
        }
    }

    /// Switch acquisition mode (`"roll"`, `"trig"`, `"single"`) or re-arm a
    /// single-shot capture (`"arm"`). Never switches automatically. Main thread only.
    pub(crate) fn set_trigger_mode(&mut self, mode: &str) -> Option<ScanJob> {
        self.apply_trigger_mode(mode, !self.is_trigger_follower)
    }

    pub(super) fn apply_trigger_mode(
        &mut self,
        mode: &str,
        allow_ring_scan: bool,
    ) -> Option<ScanJob> {
        let was_frozen = self.frozen;
        match mode {
            "roll" => {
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
                None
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
                    None
                } else {
                    allow_ring_scan.then(|| self.scan_job(false))
                }
            }
            "single" | "arm" => {
                self.trigger_mode = Some(ScopeMode::Single);
                self.trigger_high = true;
                self.single_armed = true;
                self.pending_trigger = None;
                self.completed_capture = None;
                self.frozen = false;
                if was_frozen {
                    self.clear_ring();
                }
                None
            }
            _ => None,
        }
    }

    /// Return a scan job after a trigger-source change: a newly standalone
    /// `TRIG` lane, or one `promoted` from follower (whose capture was placed
    /// from its former master's), scans for its own crossing, while a lane that
    /// already led only scans if it does not hold a valid capture.
    pub(crate) fn scan_job_for_role_change(
        &mut self,
        is_standalone: bool,
        promoted: bool,
    ) -> Option<ScanJob> {
        if self.trigger_mode != Some(ScopeMode::Trig) || self.is_trigger_follower {
            return None;
        }
        if is_standalone
            || promoted
            || !self
                .completed_capture
                .is_some_and(|c| self.capture_valid(c))
        {
            self.pending_trigger = None;
            return Some(self.scan_job(false));
        }
        None
    }

    /// Place a master's capture at the same moment on this lane's ring, if
    /// this ring still holds that moment.
    fn project(&self, c: CaptureAge) -> Option<TriggerCapture> {
        (self.total_written >= c.age_from_end && c.age_from_end <= SCOPE_RING_CAPACITY as u64).then(
            || {
                let start_seq = self.total_written - c.age_from_end;
                TriggerCapture {
                    start_seq,
                    offset: c.offset,
                    valid_end: c
                        .valid_span
                        .map(|span| (start_seq + span).min(self.total_written)),
                }
            },
        )
    }

    /// Align this follower lane to its master's captures, held and pending.
    /// A stopped ring only shares the shot it froze on in lockstep with the
    /// master; otherwise a follower beside a held or frozen master stays held
    /// empty, since its samples are not from the master's moment.
    fn sync_follower_from_master(&mut self, master_info: Option<MasterCapture>) {
        self.is_trigger_follower = true;
        let Some(mode) = self.trigger_mode else {
            return;
        };
        let is_single = mode == ScopeMode::Single;
        let Some(m) = master_info else {
            // A rolling master shares no capture: re-arm and unfreeze.
            self.pending_trigger = None;
            self.completed_capture = None;
            if is_single {
                self.single_armed = true;
                if self.frozen {
                    self.frozen = false;
                    self.clear_ring();
                }
            }
            return;
        };
        if self.frozen && m.frozen {
            let lockstep = m.completed.and_then(|c| self.project(c)).is_some_and(|p| {
                self.completed_capture
                    .is_some_and(|own| own.start_seq == p.start_seq && own.offset == p.offset)
            });
            if lockstep {
                return;
            }
        }
        if self.frozen && !m.frozen && m.completed.is_none() {
            // The master re-armed: start a clean ring beside it.
            self.frozen = false;
            self.clear_ring();
        }
        if self.frozen || m.frozen {
            self.pending_trigger = None;
            self.completed_capture = None;
            if is_single {
                self.single_armed = false;
            }
            return;
        }
        self.completed_capture = m.completed.and_then(|c| self.project(c));
        self.pending_trigger = m.pending.and_then(|c| self.project(c));
        if self.completed_capture.is_some() {
            self.samples_since_capture = 0;
        }
        if is_single {
            self.single_armed = m.completed.is_none();
        }
    }

    /// Read this master lane's trigger state for follower alignment.
    fn latest_trigger_info(&self) -> Option<MasterCapture> {
        let completed = match self.trigger_mode? {
            ScopeMode::Single => self.valid_held_single(),
            ScopeMode::Trig => self.completed_capture.filter(|&c| self.capture_valid(c)),
        };
        let age = |cap: TriggerCapture| CaptureAge {
            age_from_end: self.total_written.saturating_sub(cap.start_seq),
            offset: cap.offset,
            valid_span: cap.valid_end.map(|end| end.saturating_sub(cap.start_seq)),
        };
        Some(MasterCapture {
            completed: completed.map(age),
            pending: self.pending_trigger.filter(|_| !self.frozen).map(age),
            frozen: self.frozen,
        })
    }

    #[inline]
    pub(super) fn is_held_single(&self) -> bool {
        self.trigger_mode == Some(ScopeMode::Single)
            && !self.single_armed
            && self.completed_capture.is_some()
    }

    #[inline]
    pub(super) fn valid_held_single(&self) -> Option<TriggerCapture> {
        self.is_held_single()
            .then_some(self.completed_capture)
            .flatten()
            .filter(|&c| self.capture_valid(c))
    }

    #[inline]
    fn check_single_ring_full(&mut self) {
        if let Some(cap) = self.valid_held_single()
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

/// Align every follower lane in `keys` to `master_key`'s active capture (or
/// clear follower flags when `master_key` is `None`). Never triggers a scan.
pub(crate) fn align_group_followers(
    keys: &[ScopeBufferKey],
    master_key: Option<&ScopeBufferKey>,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) {
    if let Some(mk) = master_key {
        let master_info = scopes.get_mut(mk).and_then(|buf| {
            buf.is_trigger_follower = false;
            buf.latest_trigger_info()
        });
        for key in keys {
            if key == mk {
                continue;
            }
            if let Some(buf) = scopes.get_mut(key) {
                buf.sync_follower_from_master(master_info);
            }
        }
    } else {
        for key in keys {
            if let Some(buf) = scopes.get_mut(key) {
                buf.is_trigger_follower = false;
            }
        }
    }
}
