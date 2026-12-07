//! The oscillator `$wavemorph` and `$waveblend` share: two prepared tables
//! read at one phase and crossfaded.
//!
//! Each table keeps its own frame size, frame count and mipmap levels:
//! `position` sweeps each across its own frames, and each is band-limited for
//! the pitch on its own, so any two files blend.

use std::collections::HashMap;
use std::sync::Arc;

use modular_runtime::types::{Wav, WavData};

use crate::oscillators::wavetable_prep::{
    MipmapRead, PreparedWavetable, SharedWavetable, TableKind,
};
use crate::utils::{sanitize, voct_to_hz};

/// `wav` prepared as `kind` for an engine at `sample_rate`, or `None` when the
/// file is not loaded. Main thread only.
pub(crate) fn prepare(
    wav: &Wav,
    wav_data: &HashMap<String, Arc<WavData>>,
    sample_rate: f32,
    kind: TableKind,
) -> Option<SharedWavetable> {
    wav_data
        .get(wav.path())
        .map(|data| SharedWavetable::of_kind(data, sample_rate, kind))
}

/// A table worth reading: prepared and holding at least one frame.
#[inline(always)]
pub(crate) fn playable(table: &Option<SharedWavetable>) -> Option<&PreparedWavetable> {
    table.as_deref().filter(|t| t.is_playable())
}

/// Per-lane oscillator state.
#[derive(Clone, Copy, SeedSide)]
pub(crate) struct PairLane {
    /// Phase accumulator in `[0, 1)`.
    phase: f64,
    /// The pitch `freq` and the mipmap reads were derived from. `NaN` never
    /// matches, forcing the first computation.
    last_pitch: f32,
    /// The note's frequency in Hz.
    freq: f32,
    mip_a: MipmapRead,
    mip_b: MipmapRead,
}

impl Default for PairLane {
    fn default() -> Self {
        Self {
            phase: 0.0,
            last_pitch: f32::NAN,
            freq: 0.0,
            mip_a: MipmapRead::default(),
            mip_b: MipmapRead::default(),
        }
    }
}

impl PairLane {
    /// Forget the cached frequency and mipmap reads, which depend on the
    /// tables a patch update can replace.
    pub(crate) fn retune(&mut self) {
        self.last_pitch = f32::NAN;
    }

    /// One output sample (±5 V): table `a` crossfaded into table `b` by
    /// `crossfade` (0–5 V), each read at `position` (0–5 V across its own
    /// frames). A missing table reads as silence. Then advance the phase.
    #[inline(always)]
    pub(crate) fn step(
        &mut self,
        a: Option<&PreparedWavetable>,
        b: Option<&PreparedWavetable>,
        pitch: f32,
        crossfade: f32,
        position: f32,
        inv_sr: f64,
    ) -> f32 {
        if pitch != self.last_pitch {
            self.freq = voct_to_hz(pitch);
            if let Some(a) = a {
                self.mip_a = a.mipmap_for_freq(self.freq);
            }
            if let Some(b) = b {
                self.mip_b = b.mipmap_for_freq(self.freq);
            }
            self.last_pitch = pitch;
        }
        let mix = crossfade.clamp(0.0, 5.0) / 5.0;
        let phase = self.phase as f32;
        let read = |table: Option<&PreparedWavetable>, mip| {
            table.map_or(0.0, |t| t.read(mip, t.frame_at(position), phase))
        };
        let from = if mix < 1.0 { read(a, self.mip_a) } else { 0.0 };
        let to = if mix > 0.0 { read(b, self.mip_b) } else { 0.0 };

        let next = self.phase + self.freq as f64 * inv_sr;
        self.phase = if (0.0..1.0).contains(&next) {
            next
        } else if next.is_finite() {
            next.rem_euclid(1.0)
        } else {
            0.0
        };
        (from + (to - from) * mix) * 5.0
    }
}

/// One block slot: each lane of `lanes` steps once into `out`, reading its
/// lane of `pitch`, `crossfade` and `position`. Shared by the block paths so
/// they render as `update` does, sample for sample.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn render_slot(
    lanes: &mut [PairLane],
    out: &mut [f32],
    a: Option<&PreparedWavetable>,
    b: Option<&PreparedWavetable>,
    pitch: &[f32],
    crossfade: &[f32],
    position: &[f32],
    inv_sr: f64,
) {
    for (lane, (out, state)) in out.iter_mut().zip(lanes.iter_mut()).enumerate() {
        let sample = state.step(a, b, pitch[lane], crossfade[lane], position[lane], inv_sr);
        *out = sanitize(sample);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::SampleBuffer;
    use std::f32::consts::TAU;

    const SR: f32 = 48000.0;

    /// A table of `frames` frames of `size` samples, frame `f` holding
    /// `wave(f, phase)`.
    fn wav(size: usize, frames: usize, wave: impl Fn(usize, f32) -> f32) -> Arc<WavData> {
        let channel = (0..frames)
            .flat_map(|f| (0..size).map(move |i| (f, i as f32 / size as f32)))
            .map(|(f, phase)| wave(f, phase))
            .collect();
        Arc::new(WavData::new(
            SampleBuffer::from_samples(vec![channel], SR),
            Some(size),
        ))
    }

    fn sine(harmonic: f32, offset: f32) -> impl Fn(usize, f32) -> f32 {
        move |_, phase| (TAU * harmonic * phase + offset).sin()
    }

    fn table(wav: &Arc<WavData>, kind: TableKind) -> SharedWavetable {
        SharedWavetable::of_kind(wav, SR, kind)
    }

    /// Peak level of `samples` samples at C4.
    fn peak(
        a: Option<&PreparedWavetable>,
        b: Option<&PreparedWavetable>,
        crossfade: f32,
        position: f32,
    ) -> f32 {
        let mut lane = PairLane::default();
        (0..2000)
            .map(|_| lane.step(a, b, 0.0, crossfade, position, 1.0 / SR as f64))
            .fold(0.0, |peak, s: f32| peak.max(s.abs()))
    }

    /// Two waves in opposite phase cancel halfway through a waveform blend;
    /// their spectra are the same, so a magnitude morph holds its level.
    #[test]
    fn magnitude_tables_never_cancel() {
        let up = wav(2048, 1, sine(1.0, 0.0));
        let down = wav(2048, 1, sine(1.0, std::f32::consts::PI));
        for (kind, want) in [(TableKind::Waveform, 0.0), (TableKind::Magnitudes, 5.0)] {
            let (a, b) = (table(&up, kind), table(&down, kind));
            let level = peak(Some(&a), Some(&b), 2.5, 0.0);
            assert!((level - want).abs() < 0.05, "{kind:?}: {level}");
        }
    }

    /// A magnitude table forgets each harmonic's phase: a sine and a cosine
    /// at the same harmonic and level prepare to the same table.
    #[test]
    fn magnitude_tables_keep_only_harmonic_levels() {
        let wave = |offset: f32| {
            move |_, phase: f32| (TAU * phase + offset).sin() + 0.5 * (TAU * 3.0 * phase).sin()
        };
        let a = table(&wav(256, 1, wave(0.0)), TableKind::Magnitudes);
        let b = table(&wav(256, 1, wave(1.3)), TableKind::Magnitudes);
        let mip = a.mipmap_for_freq(100.0);
        for i in 0..64 {
            let phase = i as f32 / 64.0;
            let (x, y) = (a.read(mip, 0.0, phase), b.read(mip, 0.0, phase));
            assert!((x - y).abs() < 1e-4, "phase {phase}: {x} vs {y}");
        }
    }

    /// Rephasing a table keeps its loudness, and scales a table whose new
    /// phases would peak past ±1 back within it.
    #[test]
    fn magnitude_tables_keep_loudness_within_range() {
        let rms = |t: &SharedWavetable| {
            let mip = t.mipmap_for_freq(100.0);
            let sum: f32 = (0..4096)
                .map(|i| t.read(mip, 0.0, i as f32 / 4096.0).powi(2))
                .sum();
            (sum / 4096.0).sqrt()
        };
        let saw = wav(512, 1, |_, phase| 0.4 * (2.0 * phase - 1.0));
        let (raw, rephased) = (
            table(&saw, TableKind::Waveform),
            table(&saw, TableKind::Magnitudes),
        );
        assert!((rms(&raw) - rms(&rephased)).abs() < 1e-3);
        // A narrow pulse at full scale holds far more harmonic energy than
        // its new phases can fit under ±1.
        let pulse = wav(512, 1, |_, phase| if phase < 0.05 { 1.0 } else { -0.1 });
        let level = peak(Some(&table(&pulse, TableKind::Magnitudes)), None, 0.0, 0.0);
        assert!(level <= 5.0 + 1e-3, "{level}");
    }

    /// `crossfade` 0 plays `a` alone and 5 plays `b` alone.
    #[test]
    fn crossfade_ends_play_one_table_each() {
        let a = table(&wav(2048, 1, sine(1.0, 0.0)), TableKind::Waveform);
        let b = table(&wav(2048, 1, sine(2.0, 0.0)), TableKind::Waveform);
        let render = |crossfade| {
            let mut lane = PairLane::default();
            (0..500)
                .map(|_| lane.step(Some(&a), Some(&b), 0.0, crossfade, 0.0, 1.0 / SR as f64))
                .collect::<Vec<_>>()
        };
        let alone = |t: &SharedWavetable| {
            let mut lane = PairLane::default();
            (0..500)
                .map(|_| lane.step(Some(t), None, 0.0, 0.0, 0.0, 1.0 / SR as f64))
                .collect::<Vec<_>>()
        };
        assert_eq!(render(0.0), alone(&a));
        assert_eq!(render(5.0), alone(&b));
    }

    /// Tables of different frame sizes and counts blend: `position` sweeps
    /// each across its own frames.
    #[test]
    fn mismatched_tables_sweep_their_own_frames() {
        // Two frames: silence, then a sine.
        let a = table(
            &wav(256, 2, |f, phase| f as f32 * (TAU * phase).sin()),
            TableKind::Waveform,
        );
        // Five frames: a sine, getting quieter, down to silence.
        let b = table(
            &wav(2048, 5, |f, phase| {
                (4 - f) as f32 / 4.0 * (TAU * phase).sin()
            }),
            TableKind::Waveform,
        );
        assert!(peak(Some(&a), Some(&b), 0.0, 0.0) < 1e-3);
        assert!((peak(Some(&a), Some(&b), 0.0, 5.0) - 5.0).abs() < 0.05);
        assert!((peak(Some(&a), Some(&b), 5.0, 0.0) - 5.0).abs() < 0.05);
        assert!(peak(Some(&a), Some(&b), 5.0, 5.0) < 1e-3);
        let mid = peak(Some(&a), Some(&b), 2.5, 2.5);
        assert!((mid - 2.5).abs() < 0.05, "{mid}");
    }

    /// A table that is missing reads as silence, fading the other out.
    #[test]
    fn missing_tables_are_silent() {
        let a = table(&wav(2048, 1, sine(1.0, 0.0)), TableKind::Waveform);
        assert_eq!(peak(None, None, 2.5, 0.0), 0.0);
        let half = peak(Some(&a), None, 2.5, 0.0);
        assert!((half - 2.5).abs() < 0.05, "{half}");
        let unloaded = WavData::new(SampleBuffer::from_samples(vec![vec![]], SR), Some(256));
        let empty = Some(SharedWavetable::of_kind(
            &Arc::new(unloaded),
            SR,
            TableKind::Magnitudes,
        ));
        assert!(playable(&empty).is_none());
    }

    /// Each kind of table is built and shared on its own.
    #[test]
    fn kinds_are_shared_apart() {
        let data = wav(256, 1, sine(1.0, 0.0));
        let mut loaded = HashMap::new();
        loaded.insert("a.wav".to_string(), data);
        let wav = Wav::new("a.wav".to_string(), 1);
        let waveform = prepare(&wav, &loaded, SR, TableKind::Waveform).unwrap();
        let magnitudes = prepare(&wav, &loaded, SR, TableKind::Magnitudes).unwrap();
        let again = prepare(&wav, &loaded, SR, TableKind::Magnitudes).unwrap();
        assert!(!std::ptr::eq(&*waveform, &*magnitudes));
        assert!(std::ptr::eq(&*magnitudes, &*again));
        let missing = Wav::new("b.wav".to_string(), 1);
        assert!(prepare(&missing, &loaded, SR, TableKind::Waveform).is_none());
    }
}
