//! Off-lock one-shot `AUTO` planning: per-lane timebase recommendation and
//! the group's shared timebase, trigger and range.

use super::pitch::estimate_hz_yin;
use super::{
    AUDIO_MAX_PERIOD_MS, AUDIO_TIMEBASE_STEPS_MS, AUTO_APERIODIC_AUDIO_MS, DEFAULT_CV_TIMEBASE_MS,
    MIN_ACTIVE_SPAN, MusicalDivision, SharedTimebaseTarget, TARGET_AUDIO_CYCLES,
};
use modular_core::types::{OutputType, ScopeBufferKey};

/// Per-lane snapshot copied under a brief lock so `AUTO` scaling can run YIN
/// off-lock without stalling the audio thread.
pub(crate) struct AutoScaleLaneWork {
    pub(super) key: ScopeBufferKey,
    pub(super) output_type: OutputType,
    pub(super) sample_rate: f32,
    pub(super) bpm: f32,
    pub(super) beats_per_bar: u32,
    pub(super) is_single_mode: bool,
    pub(super) is_held_single: bool,
    pub(super) env_span: f32,
    pub(super) audio_streak: u32,
    pub(super) samples_since_crossing: u32,
    pub(super) med_ms: Option<f32>,
    pub(super) periodic_ms: Option<f32>,
    pub(super) last_interval_ms: Option<f32>,
    pub(super) extrema: Option<(f32, f32)>,
    pub(super) env_fallback: Option<(f32, f32)>,
    /// Up to 4 recent full-rate slices (`<= 4 * YIN_SLICE_LEN` samples) for
    /// off-lock YIN evaluation.
    pub(super) yin_slices: Vec<Vec<f32>>,
}

/// Prepared group work for off-lock `AUTO` analysis.
pub(crate) struct AutoScaleWork {
    pub(super) lanes: Vec<AutoScaleLaneWork>,
    pub(super) master: Option<ScopeBufferKey>,
}

/// Decided group `AUTO` parameters ready to apply under a brief lock.
pub(crate) struct AutoScalePlan {
    pub(super) chosen_ms: Option<f32>,
    pub(super) chosen_div: Option<MusicalDivision>,
    pub(super) chosen_trigger_mode: Option<&'static str>,
    pub(super) chosen_threshold: Option<f32>,
    pub(super) range_min: Option<f64>,
    pub(super) range_max: Option<f64>,
}

impl AutoScaleWork {
    /// Compute the optimal timebase, trigger mode/threshold, and range extrema
    /// completely outside `scope_collection.lock()`.
    pub(crate) fn compute(self) -> AutoScalePlan {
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
        let mut slowest: Option<(MusicalDivision, f32)> = None;
        let mut first_periodic_idx: Option<usize> = None;
        let mut preserve_single = false;
        let mut group_range_min = f32::MAX;
        let mut group_range_max = f32::MIN;

        for (idx, lane) in self.lanes.iter().enumerate() {
            if lane.is_single_mode {
                preserve_single = true;
            }
            if let Some((lo, hi)) = lane.extrema {
                group_range_min = group_range_min.min(lo);
                group_range_max = group_range_max.max(hi);
            }
            match lane.recommend_timebase() {
                SharedTimebaseTarget::AudioPeriodic(ms) => {
                    if first_periodic_idx.is_none() {
                        first_periodic_idx = Some(idx);
                    }
                    widest_periodic_ms = Some(widest_periodic_ms.map_or(ms, |cur| cur.max(ms)));
                }
                SharedTimebaseTarget::AudioAperiodic(ms) => {
                    widest_aperiodic_ms = Some(widest_aperiodic_ms.map_or(ms, |cur| cur.max(ms)));
                }
                SharedTimebaseTarget::Slow(div, ms) => {
                    slowest = Some(match slowest {
                        None => (div, ms),
                        Some((cur_div, cur_ms)) => {
                            if div == MusicalDivision::Bar && cur_div != MusicalDivision::Bar {
                                (div, ms)
                            } else if cur_div == MusicalDivision::Bar && div != MusicalDivision::Bar
                            {
                                (cur_div, cur_ms)
                            } else if ms > cur_ms {
                                (div, ms)
                            } else {
                                (cur_div, cur_ms)
                            }
                        }
                    });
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
        } else if let Some((div, _)) = slowest {
            (None, Some(div))
        } else {
            (Some(DEFAULT_CV_TIMEBASE_MS), None)
        };

        let (chosen_trigger_mode, chosen_threshold) = if preserve_single {
            (None, None)
        } else if widest_periodic_ms.is_some() {
            let ref_lane = self
                .master
                .as_ref()
                .and_then(|mk| self.lanes.iter().find(|l| &l.key == mk))
                .or_else(|| first_periodic_idx.map(|i| &self.lanes[i]));
            let thresh = ref_lane
                .and_then(|l| l.extrema.or(l.env_fallback))
                .map(|(lo, hi)| threshold_from_extrema(lo, hi))
                .unwrap_or(0.0);
            (Some("trig"), Some(thresh))
        } else {
            (Some("roll"), None)
        };

        let (range_min, range_max) = if group_range_min <= group_range_max {
            (Some(group_range_min as f64), Some(group_range_max as f64))
        } else {
            (None, None)
        };

        AutoScalePlan {
            chosen_ms,
            chosen_div,
            chosen_trigger_mode,
            chosen_threshold,
            range_min,
            range_max,
        }
    }
}

impl AutoScaleLaneWork {
    pub(super) fn recommend_timebase(&self) -> SharedTimebaseTarget {
        let beat_ms = 60_000.0 / self.bpm;
        let bar_ms = beat_ms * self.beats_per_bar as f32;

        if matches!(self.output_type, OutputType::Gate | OutputType::Trig) {
            return match self.med_ms {
                Some(p) if self.env_span >= MIN_ACTIVE_SPAN && p < beat_ms * 0.25 => {
                    SharedTimebaseTarget::Slow(MusicalDivision::Beat, beat_ms)
                }
                _ => SharedTimebaseTarget::Slow(MusicalDivision::Bar, bar_ms),
            };
        }

        // For a held `SINGLE` shot (e.g. a short audio burst captured in a
        // wide window whose live `audio_streak` decayed by the end), evaluate
        // YIN directly on the frozen capture slices before gating on live
        // crossing streaks.
        if self.is_held_single
            && !self.yin_slices.is_empty()
            && let Some(period_ms) = self
                .yin_slices
                .iter()
                .find_map(|s| estimate_hz_yin(s, self.sample_rate))
                .map(|hz| 1000.0 / hz as f32)
            && (0.05..=AUDIO_MAX_PERIOD_MS).contains(&period_ms)
        {
            let target_ms = (period_ms * TARGET_AUDIO_CYCLES).clamp(
                AUDIO_TIMEBASE_STEPS_MS[0],
                AUDIO_TIMEBASE_STEPS_MS[AUDIO_TIMEBASE_STEPS_MS.len() - 1],
            );
            return SharedTimebaseTarget::AudioPeriodic(snap_audio_step(target_ms));
        }

        let recent_cutoff = ((AUDIO_MAX_PERIOD_MS / 1000.0) * self.sample_rate) as u32;
        let is_audio_rate = self.env_span >= MIN_ACTIVE_SPAN
            && self.audio_streak >= 2
            && self.samples_since_crossing <= recent_cutoff
            && self
                .med_ms
                .is_some_and(|p| (0.05..=AUDIO_MAX_PERIOD_MS).contains(&p));

        if is_audio_rate {
            // Prefer YIN over recent full-rate slices so wavefolded / detuned /
            // harmonic-rich audio signals aren't misclassified as aperiodic
            // noise by zero-crossing jitter, while still falling back to the
            // low-jitter crossing tracker for bass below YIN's floor.
            let yin_period_ms = self
                .yin_slices
                .iter()
                .find_map(|s| estimate_hz_yin(s, self.sample_rate))
                .map(|hz| 1000.0 / hz as f32);
            if let Some(period_ms) = yin_period_ms.or(self.periodic_ms)
                && (0.05..=AUDIO_MAX_PERIOD_MS).contains(&period_ms)
            {
                let target_ms = (period_ms * TARGET_AUDIO_CYCLES).clamp(
                    AUDIO_TIMEBASE_STEPS_MS[0],
                    AUDIO_TIMEBASE_STEPS_MS[AUDIO_TIMEBASE_STEPS_MS.len() - 1],
                );
                return SharedTimebaseTarget::AudioPeriodic(snap_audio_step(target_ms));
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
                SharedTimebaseTarget::Slow(MusicalDivision::Beat, beat_ms)
            }
            _ => SharedTimebaseTarget::Slow(MusicalDivision::Bar, bar_ms),
        }
    }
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
