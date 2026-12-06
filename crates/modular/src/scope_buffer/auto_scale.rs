//! One-shot `AUTO` for a scope group: gathering lane work under the lock and
//! applying the computed plan.

#[cfg(test)]
use super::SharedTimebaseTarget;
use super::auto_plan::{AutoScaleLaneWork, AutoScalePlan, AutoScaleWork};
use super::trigger::align_group_followers;
use super::{MIN_ACTIVE_SPAN, MusicalDivision, SCOPE_RING_CAPACITY, ScopeBuffer, YIN_SLICE_LEN};
use modular_core::types::{OutputType, ScopeAutoScaleResult, ScopeBufferKey, ScopeMode};
use std::collections::HashMap;

impl ScopeBuffer {
    /// Copy up to 4 recent full-rate slices for off-lock YIN evaluation during
    /// one-shot `AUTO`. Uses the frozen capture when `SINGLE` is held.
    fn copy_auto_yin_slices(&self) -> Vec<Vec<f32>> {
        let mut slices = Vec::new();
        if self.is_held_single()
            && let Some(cap) = self.completed_capture
            && self.capture_valid(cap)
        {
            let avail = self.capture_available_samples(cap);
            if avail < 64 {
                return slices;
            }
            let len = avail.min(YIN_SLICE_LEN);
            for step in 0..4usize {
                let offset = step * len;
                if offset + len > avail {
                    break;
                }
                slices.push(self.copy_ring_slice(cap.start_seq + offset as u64, len));
            }
            return slices;
        }

        let avail = self
            .total_written
            .saturating_sub(self.continuous_start)
            .min(SCOPE_RING_CAPACITY as u64) as usize;
        if avail < 64 {
            return slices;
        }
        let len = avail.min(YIN_SLICE_LEN);
        for step in 0..4usize {
            let offset = step * len;
            if offset + len > avail {
                break;
            }
            let start = self.total_written - (offset + len) as u64;
            slices.push(self.copy_ring_slice(start, len));
        }
        slices
    }

    /// Scan the full-rate ring for accurate voltage extrema `(min, max)` used
    /// by one-shot `AUTO` vertical range fitting:
    /// - Held `SINGLE` capture: inspects the full valid held capture so zooming
    ///   in before clicking `AUTO` still frames the capture's true peaks.
    /// - Live / paused ring: inspects the latest 1 bar (at least the visible
    ///   window and at least 1 s, capped to the recorded ring) so percussive or
    ///   amplitude-modulated signals frame their true musical peaks regardless
    ///   of which millisecond `AUTO` is clicked.
    pub(crate) fn auto_range_extrema(&self) -> Option<(f32, f32)> {
        let (start_seq, count) = if self.is_held_single()
            && let Some(cap) = self.completed_capture
            && self.capture_valid(cap)
        {
            (cap.start_seq, self.capture_available_samples(cap))
        } else {
            let bar_samples =
                ((60.0 / self.bpm) * self.beats_per_bar as f32 * self.sample_rate).round() as usize;
            let min_scan = (self.sample_rate.round().max(16.0) as usize).min(SCOPE_RING_CAPACITY);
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
        let (a, b) = self.ring_slices(start_seq, count);
        for &v in a.iter().chain(b.iter()) {
            if v.is_finite() {
                if v < lo {
                    lo = v;
                }
                if v > hi {
                    hi = v;
                }
            }
        }
        (lo <= hi).then_some((lo, hi))
    }

    fn is_single_mode(&self) -> bool {
        self.trigger_mode == Some(ScopeMode::Single)
    }

    /// Apply a one-shot `AUTO` plan directly in a single pass without redundant
    /// intermediate ring scans. Caller aligns followers or runs at most one scan
    /// per standalone/master buffer.
    fn apply_auto_plan(
        &mut self,
        ms: Option<f32>,
        div: Option<MusicalDivision>,
        mode: Option<&str>,
        threshold: Option<f32>,
        allow_ring_scan: bool,
    ) {
        if let Some(d) = div {
            let target_ms = d.duration_ms(self.bpm, self.beats_per_bar);
            self.apply_timebase(target_ms, Some(d), false);
        } else if let Some(fixed_ms) = ms
            && fixed_ms.is_finite()
            && fixed_ms > 0.0
        {
            self.apply_timebase(fixed_ms.clamp(0.5, 10_000.0), None, false);
        }

        if let Some(thresh) = threshold
            && thresh.is_finite()
        {
            self.trigger_level = thresh;
        }

        if let Some(m) = mode {
            self.apply_trigger_mode(m, allow_ring_scan);
        } else if allow_ring_scan && self.trigger_mode == Some(ScopeMode::Trig) {
            self.completed_capture = self.find_latest_trigger_in_ring(self.trigger_level);
            if self.completed_capture.is_some() {
                self.samples_since_capture = 0;
            }
        }
    }

    fn prepare_auto_lane(&self, key: ScopeBufferKey) -> AutoScaleLaneWork {
        let med_ms = self
            .median_period_samples()
            .map(|p| (p / self.sample_rate) * 1000.0);
        let periodic_ms = self
            .periodic_median_period_samples()
            .map(|p| (p / self.sample_rate) * 1000.0);
        let env_span = (self.env_max - self.env_min).max(0.0);
        let extrema = self.auto_range_extrema();
        let held = self.is_held_single();
        let active_for_yin = env_span >= MIN_ACTIVE_SPAN
            || (held && extrema.is_some_and(|(lo, hi)| hi - lo >= MIN_ACTIVE_SPAN));
        let yin_slices = if self.output_type == OutputType::Cv && active_for_yin {
            self.copy_auto_yin_slices()
        } else {
            Vec::new()
        };
        AutoScaleLaneWork {
            key,
            output_type: self.output_type,
            sample_rate: self.sample_rate,
            bpm: self.bpm,
            beats_per_bar: self.beats_per_bar,
            is_single_mode: self.is_single_mode(),
            is_held_single: held,
            env_span,
            audio_streak: self.audio_streak,
            samples_since_crossing: self.samples_since_crossing,
            med_ms,
            periodic_ms,
            last_interval_ms: self.last_interval_ms(),
            extrema,
            env_fallback: self.env_initialized.then_some((self.env_min, self.env_max)),
            yin_slices,
        }
    }

    #[cfg(test)]
    pub(crate) fn recommended_timebase(&self) -> SharedTimebaseTarget {
        let dummy = ScopeBufferKey {
            module_id: String::new(),
            port_name: String::new(),
            lane: 0,
            side: None,
            ms_per_frame: 0,
            trigger_threshold: None,
            timebase_division: None,
            trigger_source: None,
            headless: None,
        };
        self.prepare_auto_lane(dummy).recommend_timebase()
    }
}

/// Phase 1 of one-shot `AUTO` (brief lock): snapshot metadata, 1-bar extrema,
/// and small full-rate YIN slices for every lane in `keys`.
pub(crate) fn prepare_auto_scale_group(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    scopes: &HashMap<ScopeBufferKey, ScopeBuffer>,
) -> AutoScaleWork {
    let lanes = keys
        .iter()
        .filter_map(|key| {
            scopes
                .get(key)
                .map(|buf| buf.prepare_auto_lane(key.clone()))
        })
        .collect();
    AutoScaleWork {
        lanes,
        master: master.cloned(),
    }
}

/// Phase 2 of one-shot `AUTO` (brief lock): apply the off-lock computed plan
/// immediately against the existing full-rate ring buffers in a single pass.
pub(crate) fn apply_auto_scale_group(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    plan: AutoScalePlan,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) -> ScopeAutoScaleResult {
    let div_str = plan.chosen_div.map(MusicalDivision::as_str);
    let has_master = master.is_some();
    for key in keys {
        if let Some(buf) = scopes.get_mut(key) {
            let scan_self = !has_master || master == Some(key);
            buf.apply_auto_plan(
                plan.chosen_ms,
                plan.chosen_div,
                plan.chosen_trigger_mode,
                plan.chosen_threshold,
                scan_self,
            );
        }
    }

    if let Some(master_key) = master {
        align_group_followers(keys, Some(master_key), scopes);
    }

    ScopeAutoScaleResult {
        ms: plan.chosen_ms.map(|v| v as f64),
        division: div_str.map(str::to_string),
        trigger_mode: plan.chosen_trigger_mode.map(str::to_string),
        trigger_threshold: plan.chosen_threshold.map(|v| v as f64),
        range_min: plan.range_min,
        range_max: plan.range_max,
    }
}

#[cfg(test)]
pub(crate) fn auto_scale_group(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) -> ScopeAutoScaleResult {
    let work = prepare_auto_scale_group(keys, master, scopes);
    let plan = work.compute();
    apply_auto_scale_group(keys, master, plan, scopes)
}
