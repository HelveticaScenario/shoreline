//! Live envelope following and crossing-interval period tracking on the
//! audio thread.

use super::{AUDIO_MAX_PERIOD_MS, MIN_ACTIVE_SPAN};

fn median_of(slice: &[f32]) -> f32 {
    let mut tmp = [0.0f32; 8];
    let n = slice.len().min(tmp.len());
    if n == 0 {
        return 0.0;
    }
    tmp[..n].copy_from_slice(&slice[..n]);
    // Insertion sort on <= 8 elements: no alloc, predictable latency.
    for i in 1..n {
        let key = tmp[i];
        let mut j = i;
        while j > 0 && tmp[j - 1] > key {
            tmp[j] = tmp[j - 1];
            j -= 1;
        }
        tmp[j] = key;
    }
    if n % 2 == 1 {
        tmp[n / 2]
    } else {
        0.5 * (tmp[n / 2 - 1] + tmp[n / 2])
    }
}

/// Envelope follower and crossing-interval tracker kept alongside a scope ring.
#[derive(Clone, Copy)]
pub(super) struct SignalAnalysis {
    pub(super) env_initialized: bool,
    pub(super) env_min: f32,
    pub(super) env_max: f32,
    env_release_coeff: f32,
    /// Precomputed `((AUDIO_MAX_PERIOD_MS / 1000.0) * sample_rate) as u32`.
    pub(super) audio_max_period_samples: u32,
    analysis_high: bool,
    pub(super) samples_since_crossing: u32,
    recent_intervals: [f32; 8],
    interval_write: usize,
    interval_count: usize,
    pub(super) audio_streak: u32,
}

impl SignalAnalysis {
    pub(super) fn new(sample_rate: f32) -> Self {
        Self {
            env_initialized: false,
            env_min: 0.0,
            env_max: 0.0,
            env_release_coeff: 1.0 - (-1.0 / (0.5 * sample_rate)).exp(),
            audio_max_period_samples: ((AUDIO_MAX_PERIOD_MS / 1000.0) * sample_rate) as u32,
            analysis_high: false,
            samples_since_crossing: u32::MAX / 2,
            recent_intervals: [0.0; 8],
            interval_write: 0,
            interval_count: 0,
            audio_streak: 0,
        }
    }

    #[inline]
    pub(super) fn span(&self) -> f32 {
        (self.env_max - self.env_min).max(0.0)
    }

    #[inline]
    pub(super) fn update(&mut self, value: f32) {
        if !value.is_finite() {
            return;
        }
        if !self.env_initialized {
            self.env_min = value;
            self.env_max = value;
            self.env_initialized = true;
        } else {
            if value > self.env_max {
                self.env_max = value;
            } else {
                self.env_max += self.env_release_coeff * (value - self.env_max);
            }
            if value < self.env_min {
                self.env_min = value;
            } else {
                self.env_min += self.env_release_coeff * (value - self.env_min);
            }
        }

        let span = self.span();
        let mid = 0.5 * (self.env_min + self.env_max);
        let hyst = (span * 0.12).max(0.005);

        self.samples_since_crossing = self.samples_since_crossing.saturating_add(1);
        if self.samples_since_crossing > self.audio_max_period_samples {
            self.audio_streak = 0;
        }
        if !self.analysis_high && value > mid + hyst {
            self.analysis_high = true;
            if span >= MIN_ACTIVE_SPAN
                && self.samples_since_crossing > 1
                && self.samples_since_crossing < u32::MAX / 4
            {
                let interval = self.samples_since_crossing as f32;
                let max_audio = self.audio_max_period_samples as f32;
                if interval <= max_audio {
                    if self.audio_streak == 0 {
                        self.interval_count = 0;
                        self.interval_write = 0;
                    }
                    self.audio_streak = self.audio_streak.saturating_add(1);
                } else {
                    self.audio_streak = 0;
                    if self.interval_count > 0 {
                        let prev_med = median_of(&self.recent_intervals[..self.interval_count]);
                        if prev_med <= max_audio {
                            self.interval_count = 0;
                            self.interval_write = 0;
                        }
                    }
                }
                self.recent_intervals[self.interval_write % self.recent_intervals.len()] = interval;
                self.interval_write = self.interval_write.wrapping_add(1);
                if self.interval_count < self.recent_intervals.len() {
                    self.interval_count += 1;
                }
            }
            self.samples_since_crossing = 0;
        } else if self.analysis_high && value < mid - hyst {
            self.analysis_high = false;
        }
    }

    pub(super) fn median_period_samples(&self) -> Option<f32> {
        if self.interval_count < 3 {
            return None;
        }
        let med = median_of(&self.recent_intervals[..self.interval_count]);
        (med.is_finite() && med >= 2.0).then_some(med)
    }

    /// Median period in samples only when recent crossing intervals are
    /// consistent (low jitter), rejecting aperiodic signals such as noise.
    pub(super) fn periodic_median_period_samples(&self) -> Option<f32> {
        let med = self.median_period_samples()?;
        let n = self.interval_count;
        if med < 24.0 {
            if n < self.recent_intervals.len() {
                return None;
            }
            let mut lo = f32::MAX;
            let mut hi = f32::MIN;
            for &iv in &self.recent_intervals[..n] {
                lo = lo.min(iv);
                hi = hi.max(iv);
            }
            return (hi - lo <= 1.5).then_some(med);
        }
        let tolerance = (med * 0.06).max(1.0);
        let consistent = self.recent_intervals[..n]
            .iter()
            .filter(|&&iv| (iv - med).abs() <= tolerance)
            .count();
        (consistent + 1 >= n).then_some(med)
    }

    pub(super) fn last_interval_ms(&self, sample_rate: f32) -> Option<f32> {
        if self.interval_count == 0 {
            return None;
        }
        let idx = self.interval_write.wrapping_sub(1) % self.recent_intervals.len();
        let samples = self.recent_intervals[idx];
        (samples.is_finite() && samples >= 2.0).then_some((samples / sample_rate) * 1000.0)
    }
}
