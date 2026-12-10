//! One-shot `AUTO` for a scope group: O(1) metadata capture under the lock,
//! off-lock extrema/YIN/timebase/range planning against synced ring mirrors,
//! and single-pass application.

use super::buffer::{copy_ring_into, finite_range_opt, ring_slices};
use super::mirror::ScopeMirrors;
use super::pitch::estimate_hz_yin;
use super::trigger::ScanJob;
use super::{
    AUDIO_MAX_PERIOD_MS, AUDIO_TIMEBASE_STEPS_MS, AUTO_APERIODIC_AUDIO_MS, MIN_ACTIVE_SPAN,
    MusicalDivision, SCOPE_RING_CAPACITY, ScopeBuffer, SharedTimebaseTarget, TARGET_AUDIO_CYCLES,
    YIN_SLICE_LEN,
};
use modular_core::types::{OutputType, ScopeAutoScaleResult, ScopeBufferKey, ScopeMode};
use std::collections::HashMap;

const SNAP_RANGE_STEPS: &[f64] = &[0.25, 0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 200.0];

fn snap_range_step(peak: f64) -> f64 {
    let p = peak.max(0.0);
    for &step in SNAP_RANGE_STEPS {
        if p <= step * 1.02 {
            return step;
        }
    }
    (p / 100.0).ceil() * 100.0
}

/// Fit a clean snapped `[min, max]` voltage range from observed extremes,
/// falling back to settled port bounds or standard modular defaults when silent.
pub(crate) fn compute_auto_range(
    extrema: Option<(f32, f32)>,
    bounds: Option<(f32, f32)>,
    is_gate_or_trig: bool,
) -> (f64, f64) {
    let (obs_min, obs_max) = match extrema {
        Some((lo, hi)) if lo.is_finite() && hi.is_finite() => (lo as f64, hi as f64),
        _ => (0.0, 0.0),
    };
    let has_signal = obs_min.abs() >= 0.01 || obs_max.abs() >= 0.01 || (obs_max - obs_min) >= 0.01;

    if is_gate_or_trig {
        let bipolar = obs_min < -0.05;
        let peak = if bipolar {
            5.0_f64.max(obs_min.abs()).max(obs_max.abs())
        } else {
            5.0_f64.max(obs_max)
        };
        let step = snap_range_step(peak);
        return if bipolar { (-step, step) } else { (0.0, step) };
    }

    if has_signal {
        let bipolar = obs_min < -0.02 * obs_max.abs().max(0.5);
        let peak = if bipolar {
            obs_min.abs().max(obs_max.abs())
        } else {
            obs_max.max(0.25)
        };
        let step = snap_range_step(peak);
        return if bipolar { (-step, step) } else { (0.0, step) };
    }

    if let Some((b0, b1)) = bounds
        && b0.is_finite()
        && b1.is_finite()
    {
        let lo = (b0 as f64).min(b1 as f64);
        let hi = (b0 as f64).max(b1 as f64);
        if hi > lo {
            if lo >= -0.01 && hi > 0.0 {
                return (0.0, snap_range_step(hi));
            }
            let step = snap_range_step(lo.abs().max(hi.abs()));
            return (-step, step);
        }
    }

    (-5.0, 5.0)
}

#[derive(Clone, Copy)]
enum YinSource {
    /// Held `SINGLE`: slices advance forward from `start_seq`.
    Forward { start_seq: u64, avail: usize },
    /// Live / paused: slices step backward from `end_seq`.
    Backward { end_seq: u64, avail: usize },
}

/// O(1) per-lane metadata copied under the scope lock so extrema scans and YIN
/// pitch detection run off-lock against `ScopeMirrors`.
struct AutoScaleLaneWork {
    ring_id: u64,
    output_type: OutputType,
    bounds: Option<(f32, f32)>,
    sample_rate: f32,
    bpm: f32,
    beats_per_bar: u32,
    is_single_mode: bool,
    is_held_single: bool,
    env_span: f32,
    audio_streak: u32,
    samples_since_crossing: u32,
    audio_max_period_samples: u32,
    med_ms: Option<f32>,
    periodic_ms: Option<f32>,
    last_interval_ms: Option<f32>,
    env_fallback: Option<(f32, f32)>,
    extrema_range: Option<(u64, usize)>,
    yin_source: Option<YinSource>,
}

/// Prepared group work for off-lock `AUTO` analysis.
pub(crate) struct AutoScaleWork {
    lanes: Vec<AutoScaleLaneWork>,
    master_idx: Option<usize>,
}

/// Decided group `AUTO` parameters ready to apply under a brief lock.
pub(crate) struct AutoScalePlan {
    chosen_ms: Option<f32>,
    chosen_div: Option<MusicalDivision>,
    chosen_trigger_mode: Option<&'static str>,
    chosen_threshold: Option<f32>,
    range_min: Option<f64>,
    range_max: Option<f64>,
}

fn ring_extrema(ring: &[f32], start_seq: u64, count: usize) -> Option<(f32, f32)> {
    if count == 0 {
        return None;
    }
    let (a, b) = ring_slices(ring, start_seq, count);
    match (finite_range_opt(a), finite_range_opt(b)) {
        (Some((lo1, hi1)), Some((lo2, hi2))) => Some((lo1.min(lo2), hi1.max(hi2))),
        (Some(r), None) | (None, Some(r)) => Some(r),
        (None, None) => None,
    }
}

fn estimate_yin_period_ms(
    ring: &[f32],
    source: YinSource,
    sample_rate: f32,
    scratch: &mut [f32; YIN_SLICE_LEN],
) -> Option<f32> {
    let avail = match source {
        YinSource::Forward { avail, .. } | YinSource::Backward { avail, .. } => avail,
    };
    if avail < 64 {
        return None;
    }
    let len = avail.min(YIN_SLICE_LEN);
    for step in 0..4usize {
        let offset = step * len;
        if offset + len > avail {
            break;
        }
        let start = match source {
            YinSource::Forward { start_seq, .. } => start_seq + offset as u64,
            YinSource::Backward { end_seq, .. } => end_seq - (offset + len) as u64,
        };
        copy_ring_into(ring, start, &mut scratch[..len]);
        if let Some(hz) = estimate_hz_yin(&scratch[..len], sample_rate) {
            return Some(1000.0 / hz as f32);
        }
    }
    None
}

fn audio_step_from_period(period_ms: f32) -> Option<f32> {
    (0.05..=AUDIO_MAX_PERIOD_MS)
        .contains(&period_ms)
        .then(|| snap_audio_step(period_ms * TARGET_AUDIO_CYCLES))
}

impl AutoScaleLaneWork {
    fn compute_extrema(&self, ring: Option<&[f32]>) -> Option<(f32, f32)> {
        let (start_seq, count) = self.extrema_range?;
        ring_extrema(ring?, start_seq, count)
    }

    fn recommend_timebase(
        &self,
        ring: Option<&[f32]>,
        extrema: Option<(f32, f32)>,
        scratch: &mut [f32; YIN_SLICE_LEN],
    ) -> SharedTimebaseTarget {
        let beat_ms = MusicalDivision::Beat.duration_ms(self.bpm, self.beats_per_bar);

        if matches!(self.output_type, OutputType::Gate | OutputType::Trig) {
            return match self.med_ms {
                Some(p) if self.env_span >= MIN_ACTIVE_SPAN && p < beat_ms * 0.25 => {
                    SharedTimebaseTarget::Slow(MusicalDivision::Beat)
                }
                _ => SharedTimebaseTarget::Slow(MusicalDivision::Bar),
            };
        }

        let active_for_yin = self.env_span >= MIN_ACTIVE_SPAN
            || (self.is_held_single && extrema.is_some_and(|(lo, hi)| hi - lo >= MIN_ACTIVE_SPAN));
        let run_yin = |scratch: &mut [f32; YIN_SLICE_LEN]| {
            if !active_for_yin {
                return None;
            }
            estimate_yin_period_ms(ring?, self.yin_source?, self.sample_rate, scratch)
        };

        // For a held `SINGLE` shot (e.g. a short audio burst captured in a
        // wide window whose live `audio_streak` decayed by the end), evaluate
        // YIN directly on the frozen capture slices before gating on live
        // crossing streaks.
        if self.is_held_single
            && let Some(step) = run_yin(scratch).and_then(audio_step_from_period)
        {
            return SharedTimebaseTarget::AudioPeriodic(step);
        }

        let is_audio_rate = self.env_span >= MIN_ACTIVE_SPAN
            && self.audio_streak >= 2
            && self.samples_since_crossing <= self.audio_max_period_samples
            && self
                .med_ms
                .is_some_and(|p| (0.05..=AUDIO_MAX_PERIOD_MS).contains(&p));

        if is_audio_rate {
            // Prefer YIN over recent full-rate slices so wavefolded / detuned /
            // harmonic-rich audio signals aren't misclassified as aperiodic
            // noise by zero-crossing jitter, while still falling back to the
            // low-jitter crossing tracker for bass below YIN's floor.
            if let Some(step) = run_yin(scratch)
                .or(self.periodic_ms)
                .and_then(audio_step_from_period)
            {
                return SharedTimebaseTarget::AudioPeriodic(step);
            }
            return SharedTimebaseTarget::AudioAperiodic(AUTO_APERIODIC_AUDIO_MS);
        }

        let effective_slow_ms = self
            .med_ms
            .map(|m| m.max(self.last_interval_ms.unwrap_or(0.0)))
            .or(self.last_interval_ms);
        let elapsed_ms = (self.samples_since_crossing as f32 / self.sample_rate) * 1000.0;
        match effective_slow_ms {
            Some(p)
                if self.env_span >= MIN_ACTIVE_SPAN
                    && elapsed_ms < beat_ms * 0.75
                    && p < beat_ms * 0.75 =>
            {
                SharedTimebaseTarget::Slow(MusicalDivision::Beat)
            }
            _ => SharedTimebaseTarget::Slow(MusicalDivision::Bar),
        }
    }
}

impl AutoScaleWork {
    /// Compute the optimal timebase, trigger mode/threshold, and snapped
    /// vertical range completely outside the scope lock, reading `mirrors`.
    pub(crate) fn compute(self, mirrors: &ScopeMirrors) -> AutoScalePlan {
        self.compute_with(|ring_id| mirrors.ring(ring_id))
    }

    fn compute_with<'a>(self, ring_for: impl Fn(u64) -> Option<&'a [f32]>) -> AutoScalePlan {
        if self.lanes.is_empty() {
            return AutoScalePlan {
                chosen_ms: None,
                chosen_div: None,
                chosen_trigger_mode: None,
                chosen_threshold: None,
                range_min: None,
                range_max: None,
            };
        }
        let mut widest_periodic_ms: Option<f32> = None;
        let mut widest_aperiodic_ms: Option<f32> = None;
        let mut slowest: Option<MusicalDivision> = None;
        let mut first_periodic_idx: Option<usize> = None;
        let mut preserve_single = false;
        let mut group_range_min = f32::MAX;
        let mut group_range_max = f32::MIN;
        let mut all_gate_or_trig = true;
        let mut all_bounded = true;
        let mut bounds_lo = f32::MAX;
        let mut bounds_hi = f32::MIN;
        let mut scratch = [0.0f32; YIN_SLICE_LEN];
        let mut lane_extrema: Vec<Option<(f32, f32)>> = Vec::with_capacity(self.lanes.len());

        for (idx, lane) in self.lanes.iter().enumerate() {
            if lane.is_single_mode {
                preserve_single = true;
            }
            if !matches!(lane.output_type, OutputType::Gate | OutputType::Trig) {
                all_gate_or_trig = false;
            }
            if let Some((lo, hi)) = lane.bounds {
                bounds_lo = bounds_lo.min(lo.min(hi));
                bounds_hi = bounds_hi.max(lo.max(hi));
            } else {
                all_bounded = false;
            }
            let ring = ring_for(lane.ring_id);
            let extrema = lane.compute_extrema(ring);
            lane_extrema.push(extrema);
            if let Some((lo, hi)) = extrema {
                group_range_min = group_range_min.min(lo);
                group_range_max = group_range_max.max(hi);
            }
            match lane.recommend_timebase(ring, extrema, &mut scratch) {
                SharedTimebaseTarget::AudioPeriodic(ms) => {
                    if first_periodic_idx.is_none() {
                        first_periodic_idx = Some(idx);
                    }
                    widest_periodic_ms = Some(widest_periodic_ms.map_or(ms, |cur| cur.max(ms)));
                }
                SharedTimebaseTarget::AudioAperiodic(ms) => {
                    widest_aperiodic_ms = Some(widest_aperiodic_ms.map_or(ms, |cur| cur.max(ms)));
                }
                SharedTimebaseTarget::Slow(div) => {
                    slowest = slowest.max(Some(div));
                }
            }
        }

        let widest_audio_ms = match (widest_periodic_ms, widest_aperiodic_ms) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) | (None, Some(a)) => Some(a),
            (None, None) => None,
        };

        let (chosen_ms, chosen_div) = if let Some(ms) = widest_audio_ms {
            (Some(ms), None)
        } else {
            (None, slowest)
        };

        let (chosen_trigger_mode, chosen_threshold) = if preserve_single {
            (None, None)
        } else if widest_periodic_ms.is_some() {
            let ref_idx = self.master_idx.or(first_periodic_idx);
            let thresh = ref_idx
                .and_then(|i| lane_extrema[i].or(self.lanes[i].env_fallback))
                .map(|(lo, hi)| threshold_from_extrema(lo, hi))
                .unwrap_or(0.0);
            (Some("trig"), Some(thresh))
        } else {
            (Some("roll"), None)
        };

        let group_extrema =
            (group_range_min <= group_range_max).then_some((group_range_min, group_range_max));
        let group_bounds =
            (all_bounded && bounds_lo <= bounds_hi).then_some((bounds_lo, bounds_hi));
        let (rmin, rmax) = compute_auto_range(group_extrema, group_bounds, all_gate_or_trig);

        AutoScalePlan {
            chosen_ms,
            chosen_div,
            chosen_trigger_mode,
            chosen_threshold,
            range_min: Some(rmin),
            range_max: Some(rmax),
        }
    }
}

impl ScopeBuffer {
    fn auto_range_window(&self) -> Option<(u64, usize)> {
        let (start_seq, count) = if let Some(cap) = self.valid_held_single() {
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
        (count > 0).then_some((start_seq, count))
    }

    #[cfg(test)]
    pub(crate) fn auto_range_extrema(&self) -> Option<(f32, f32)> {
        let (start_seq, count) = self.auto_range_window()?;
        ring_extrema(&self.ring, start_seq, count)
    }

    fn yin_source(&self) -> Option<YinSource> {
        if self.output_type != OutputType::Cv {
            return None;
        }
        if let Some(cap) = self.valid_held_single() {
            let avail = self.capture_available_samples(cap);
            return (avail >= 64).then_some(YinSource::Forward {
                start_seq: cap.start_seq,
                avail,
            });
        }
        let avail = self
            .total_written
            .saturating_sub(self.continuous_start)
            .min(SCOPE_RING_CAPACITY as u64) as usize;
        (avail >= 64).then_some(YinSource::Backward {
            end_seq: self.total_written,
            avail,
        })
    }

    fn prepare_auto_lane(&self) -> AutoScaleLaneWork {
        let med_ms = self
            .analysis
            .median_period_samples()
            .map(|p| (p / self.sample_rate) * 1000.0);
        let periodic_ms = self
            .analysis
            .periodic_median_period_samples()
            .map(|p| (p / self.sample_rate) * 1000.0);
        AutoScaleLaneWork {
            ring_id: self.ring_id,
            output_type: self.output_type,
            bounds: self.bounds,
            sample_rate: self.sample_rate,
            bpm: self.bpm,
            beats_per_bar: self.beats_per_bar,
            is_single_mode: self.trigger_mode == Some(ScopeMode::Single),
            is_held_single: self.is_held_single(),
            env_span: self.analysis.span(),
            audio_streak: self.analysis.audio_streak,
            samples_since_crossing: self.analysis.samples_since_crossing,
            audio_max_period_samples: self.analysis.audio_max_period_samples,
            med_ms,
            periodic_ms,
            last_interval_ms: self.analysis.last_interval_ms(self.sample_rate),
            env_fallback: self
                .analysis
                .env_initialized
                .then_some((self.analysis.env_min, self.analysis.env_max)),
            extrema_range: self.auto_range_window(),
            yin_source: self.yin_source(),
        }
    }

    /// Apply a one-shot `AUTO` plan in a single pass, returning at most one
    /// scan job per standalone or master buffer; the caller aligns followers.
    fn apply_auto_plan(
        &mut self,
        ms: Option<f32>,
        div: Option<MusicalDivision>,
        mode: Option<&str>,
        threshold: Option<f32>,
        allow_ring_scan: bool,
    ) -> Option<ScanJob> {
        let _ = self.apply_timebase_choice(ms, div, false);

        if let Some(thresh) = threshold
            && thresh.is_finite()
        {
            self.trigger_level = thresh;
        }

        if let Some(m) = mode {
            self.apply_trigger_mode(m, allow_ring_scan)
        } else if allow_ring_scan && self.trigger_mode == Some(ScopeMode::Trig) {
            Some(self.scan_job(false))
        } else {
            None
        }
    }

    #[cfg(test)]
    pub(crate) fn recommended_timebase(&self) -> SharedTimebaseTarget {
        let lane = self.prepare_auto_lane();
        let ring = Some(&self.ring[..]);
        let extrema = lane.compute_extrema(ring);
        let mut scratch = [0.0f32; YIN_SLICE_LEN];
        lane.recommend_timebase(ring, extrema, &mut scratch)
    }

    #[cfg(test)]
    pub(crate) fn last_interval_ms(&self) -> Option<f32> {
        self.analysis.last_interval_ms(self.sample_rate)
    }
}

/// Phase 1 of one-shot `AUTO` (brief lock): sync ring mirrors and snapshot O(1)
/// metadata for every lane in `keys`.
pub(crate) fn prepare_auto_scale_group(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    scopes: &HashMap<ScopeBufferKey, ScopeBuffer>,
    mirrors: &mut ScopeMirrors,
) -> AutoScaleWork {
    let mut lanes = Vec::with_capacity(keys.len());
    let mut master_idx = None;
    for key in keys {
        if let Some(buf) = scopes.get(key) {
            mirrors.sync(buf);
            if master == Some(key) {
                master_idx = Some(lanes.len());
            }
            lanes.push(buf.prepare_auto_lane());
        }
    }
    AutoScaleWork { lanes, master_idx }
}

/// Phase 2 of one-shot `AUTO` (brief lock): apply the off-lock computed plan
/// and return any trigger scan jobs (syncing `mirrors` for each).
pub(crate) fn apply_auto_scale_group(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    plan: AutoScalePlan,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
    mirrors: &mut ScopeMirrors,
) -> (ScopeAutoScaleResult, Vec<(ScopeBufferKey, ScanJob)>) {
    let div_str = plan.chosen_div.map(MusicalDivision::as_str);
    let has_master = master.is_some();
    let mut jobs = Vec::new();
    for key in keys {
        if let Some(buf) = scopes.get_mut(key) {
            let scan_self = !has_master || master == Some(key);
            if let Some(job) = buf.apply_auto_plan(
                plan.chosen_ms,
                plan.chosen_div,
                plan.chosen_trigger_mode,
                plan.chosen_threshold,
                scan_self,
            ) {
                mirrors.sync(buf);
                jobs.push((key.clone(), job));
            }
        }
    }

    let result = ScopeAutoScaleResult {
        ms: plan.chosen_ms.map(|v| v as f64),
        division: div_str.map(str::to_string),
        trigger_mode: plan.chosen_trigger_mode.map(str::to_string),
        trigger_threshold: plan.chosen_threshold.map(|v| v as f64),
        range_min: plan.range_min,
        range_max: plan.range_max,
    };
    (result, jobs)
}

#[cfg(test)]
pub(crate) fn auto_scale_group(
    keys: &[ScopeBufferKey],
    master: Option<&ScopeBufferKey>,
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
) -> ScopeAutoScaleResult {
    let mut mirrors = ScopeMirrors::default();
    let work = prepare_auto_scale_group(keys, master, scopes, &mut mirrors);
    let plan = work.compute(&mirrors);
    let (result, jobs) = apply_auto_scale_group(keys, master, plan, scopes, &mut mirrors);
    for (key, job) in jobs {
        let found = mirrors
            .ring(job.ring_id)
            .and_then(|ring| super::scan_for_trigger(ring, &job));
        if let Some(buf) = scopes.get_mut(&key) {
            buf.finish_scan(&job, found);
        }
    }
    if master.is_some() {
        super::align_group_followers(keys, master, scopes);
    }
    result
}

/// Recommended rising-edge trigger threshold (volts) from observed voltage
/// extrema: snaps cleanly to 0 V when the signal straddles zero symmetrically,
/// else uses the rounded midpoint.
fn threshold_from_extrema(lo: f32, hi: f32) -> f32 {
    let span = (hi - lo).max(0.0);
    if span < MIN_ACTIVE_SPAN {
        return 0.0;
    }
    let mid = 0.5 * (lo + hi);
    if lo < -0.15 * span && hi > 0.15 * span && mid.abs() < 0.15 * span {
        0.0
    } else {
        (mid * 100.0).round() / 100.0
    }
}

fn snap_audio_step(target_ms: f32) -> f32 {
    let clamped = target_ms.clamp(
        AUDIO_TIMEBASE_STEPS_MS[0],
        AUDIO_TIMEBASE_STEPS_MS[AUDIO_TIMEBASE_STEPS_MS.len() - 1],
    );
    let mut best = AUDIO_TIMEBASE_STEPS_MS[0];
    let mut best_ratio = f32::INFINITY;
    for &step in AUDIO_TIMEBASE_STEPS_MS {
        let ratio = (clamped / step).max(step / clamped);
        if ratio < best_ratio {
            best_ratio = ratio;
            best = step;
        }
    }
    best
}
