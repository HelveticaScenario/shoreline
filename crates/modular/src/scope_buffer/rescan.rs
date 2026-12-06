//! Trigger scans a main-thread control asks for. A control never scans under
//! the scope lock: it records a request, which settles against a copy of the
//! ring with the lock released.

use super::trigger::crossing_offset;
use super::{MIN_ACTIVE_SPAN, SCOPE_RING_CAPACITY, SCOPE_RING_MASK, ScopeBuffer, TriggerCapture};
#[cfg(test)]
use modular_core::types::ScopeBufferKey;
use modular_core::types::ScopeMode;
#[cfg(test)]
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

/// A pending ring scan, identified by `epoch`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Rescan {
    epoch: u64,
    /// Keep the current capture unless the scan finds one spanning more.
    widen: bool,
    /// The completed capture when the scan was asked for.
    before: Option<TriggerCapture>,
}

impl ScopeBuffer {
    /// Ask for a scan of the ring for the latest crossing of the trigger
    /// level, settled through a [`ScanJob`].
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
            super::align_group_followers(keys, master, scopes);
        }
    }
}
