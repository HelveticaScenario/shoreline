//! FFT-based mipmap generation for anti-aliased wavetable playback.
//!
//! [`PreparedWavetable`] takes a [`WavData`], splits it into equal-size frames,
//! and generates a band-limited mipmap pyramid — each level halves the spectral
//! bandwidth of the one before it, down to the fundamental alone. At read
//! time, the oscillator plays the brightest level whose harmonics all stay
//! below Nyquist at its playback frequency, and fades into the next level (or,
//! past the last, into silence) over the last whole tone before that limit, so
//! a pitch sweep never aliases and its brightness never jumps.
//!
//! Construction is main-thread only and allocates freely. [`read`] and
//! [`mipmap_for_freq`] are allocation-free and suitable for the audio thread.
//! [`SharedWavetable::of`] reuses a table some module already holds, so a
//! patch update rebuilds nothing for a table that has not changed.
//!
//! [`read`]: PreparedWavetable::read
//! [`mipmap_for_freq`]: PreparedWavetable::mipmap_for_freq

use std::ops::Deref;
use std::sync::{Arc, Mutex, PoisonError, Weak};

use rustfft::FftPlanner;
use rustfft::num_complex::Complex;

use modular_runtime::patch::Patch;
use modular_runtime::types::{
    CableSource, Connect, LaneExpansion, PreviousIds, SampleBuffer, WavData,
};

/// Fallback frame size used when the WAV has no detected frame size or one
/// too short to hold a harmonic (under 4 samples).
const DEFAULT_FRAME_SIZE: usize = 2048;

/// Oversampling factor for mipmap tables. Level 0's IFFT output is computed at
/// `frame_size * OVERSAMPLE` samples per frame, giving the linear interpolation
/// in `read_sample` much more accuracy without needing higher-order filters.
const OVERSAMPLE: usize = 8;

/// Levels stored at level 0's size. The last of them reads its top harmonic
/// `8 * OVERSAMPLE` samples per cycle, and each level after halves its table
/// as it halves its harmonics, keeping that resolution: the aliasing of linear
/// interpolation stays as low as with full-size tables, while the darker
/// levels store a fraction of them.
const FULL_SIZE_LEVELS: usize = 3;

/// Fewest samples per frame a level stores, keeping the fundamental smooth on
/// the darkest levels.
const MIN_LEVEL_TABLE: usize = 2048;

/// Width of each level's fade below its limit: a whole tone.
const FADE_OCTAVES: f32 = 1.0 / 6.0;

/// Harmonic `k` of a magnitude table starts at phase `MAGNITUDE_PHASE · k²`.
/// Golden-ratio quadratic phases keep the peak low for saws, pulses and flat
/// spectra alike, and depend on nothing but `k`, so every magnitude table puts
/// each harmonic at the same phase.
const MAGNITUDE_PHASE: f64 = std::f64::consts::PI * 1.236_067_977_499_79;

/// The mipmap levels to read at a playback frequency: `level`, blended toward
/// `level + 1` (silence past the last level) by `next_weight` in `[0, 1]`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct MipmapRead {
    pub level: usize,
    pub next_weight: f32,
}

/// One band-limited copy of every frame.
#[derive(Debug, Clone)]
struct MipmapLevel {
    /// `frame_count * table_size` samples, frames stored back-to-back.
    samples: Vec<f32>,
    /// Samples per frame in this level.
    table_size: usize,
    /// `log2` of the playback frequency in Hz below which all of this level's
    /// harmonics stay below Nyquist.
    limit: f32,
}

/// A WAV loaded and prepared for band-limited wavetable playback.
///
/// Stores a mipmap pyramid of time-domain samples, one level per spectral
/// halving, from full bandwidth at level 0 to the fundamental alone. All
/// levels share the same frame count; each stores frames of
/// `level_table_size` samples.
#[derive(Debug, Clone)]
pub struct PreparedWavetable {
    levels: Vec<MipmapLevel>,
    /// Original samples per frame from the WAV metadata.
    pub frame_size: usize,
    /// Number of frames in the table.
    pub frame_count: usize,
}

impl PreparedWavetable {
    /// Prepare a wavetable from a loaded WAV.
    ///
    /// Reads channel 0. The frame size is taken from `wav.detected_frame_size`,
    /// falling back to [`DEFAULT_FRAME_SIZE`] when the metadata is absent or
    /// degenerate. Frames past the end of the channel (i.e. if the sample
    /// count isn't a clean multiple of `frame_size`) are discarded.
    ///
    /// Main thread only — allocates and runs FFTs.
    pub fn from_wav_data(wav: &WavData, sample_rate: f32) -> Self {
        let mut frame_size = wav.detected_frame_size.unwrap_or(DEFAULT_FRAME_SIZE);
        if frame_size < 4 {
            frame_size = DEFAULT_FRAME_SIZE;
        }

        let total_samples = wav.frame_count();
        let frame_count = total_samples / frame_size;

        // Levels down to the last one that keeps the fundamental: level `l`
        // keeps `frame_size / 2^(l+1)` bins, at least 2 while `l <= log2 - 2`.
        let mipmap_count = integer_log2(frame_size) - 1;

        let channel = 0;

        let nyquist = sample_rate / 2.0;
        let mut levels: Vec<MipmapLevel> = (0..mipmap_count)
            .map(|level| MipmapLevel {
                samples: vec![0.0f32; frame_count * level_table_size(frame_size, level)],
                table_size: level_table_size(frame_size, level),
                limit: (nyquist / (level_cutoff(frame_size, level) - 1) as f32).log2(),
            })
            .collect();

        if total_samples == 0 || wav.channel_count() == 0 || frame_count == 0 {
            return Self {
                levels,
                frame_size,
                frame_count,
            };
        }

        let mut planner = FftPlanner::<f32>::new();
        let fft_forward = planner.plan_fft_forward(frame_size);
        let fft_inverses: Vec<_> = levels
            .iter()
            .map(|level| planner.plan_fft_inverse(level.table_size))
            .collect();

        // Scratch buffers reused across frames.
        let mut spectrum: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); frame_size];
        let mut padded: Vec<Complex<f32>> =
            vec![Complex::new(0.0, 0.0); level_table_size(frame_size, 0)];
        // The forward FFT (size frame_size) leaves bins scaled by frame_size.
        // The inverse FFT (any size) is unnormalized in rustfft.
        // To recover the original amplitude we divide by frame_size.
        let inv_n = 1.0 / frame_size as f32;

        for frame_idx in 0..frame_count {
            // Load channel 0 samples for this frame into the FFT input buffer.
            let src_base = frame_idx * frame_size;
            for (i, bin) in spectrum.iter_mut().enumerate() {
                *bin = Complex::new(wav.read(channel, src_base + i), 0.0);
            }

            fft_forward.process(&mut spectrum);

            // Level 0 = full bandwidth. For each subsequent level, zero bins
            // at index >= frame_size / (2 << l). Mirror to the negative-
            // frequency half so the IFFT produces real output.
            //
            // The forward FFT produces `frame_size` bins. We zero-pad the
            // spectrum to the level's table size for the inverse FFT, placing the
            // positive-frequency half at the start and the negative-frequency
            // half at the end, with zeros in the middle. This is the standard
            // zero-padded IFFT oversampling approach.
            for (level, (level_table, fft_inverse)) in
                levels.iter_mut().zip(&fft_inverses).enumerate()
            {
                let table_size = level_table.table_size;
                let padded = &mut padded[..table_size];
                padded.fill(Complex::new(0.0, 0.0));

                let cutoff = level_cutoff(frame_size, level);

                // Copy positive-frequency bins [0..cutoff) to padded[0..cutoff).
                padded[..cutoff].copy_from_slice(&spectrum[..cutoff]);

                // Copy negative-frequency bins. In the original frame_size FFT,
                // negative frequencies are at indices [frame_size-cutoff+1 .. frame_size-1].
                // In the padded table_size buffer, they go at
                // [table_size-cutoff+1 .. table_size-1].
                for k in 1..cutoff {
                    padded[table_size - k] = spectrum[frame_size - k];
                }

                // DC bin (index 0) is already copied. Nyquist bin (index half)
                // is excluded for all levels since cutoff <= half.

                fft_inverse.process(padded);

                let dest_base = frame_idx * table_size;
                let dest = &mut level_table.samples[dest_base..dest_base + table_size];
                for (i, c) in padded.iter().enumerate() {
                    dest[i] = c.re * inv_n;
                }
            }
        }

        Self {
            levels,
            frame_size,
            frame_count,
        }
    }

    /// Prepare `wav` keeping only how loud each harmonic is in each frame:
    /// every harmonic restarts at a fixed phase that depends only on its
    /// number, so two magnitude tables blend their harmonics' levels, never
    /// cancelling each other. The levels are kept exactly unless the new
    /// phases would peak past ±1, when the whole table is scaled to fit.
    ///
    /// Main thread only — allocates and runs FFTs.
    pub fn from_magnitudes(wav: &WavData, sample_rate: f32) -> Self {
        let mut frame_size = wav.detected_frame_size.unwrap_or(DEFAULT_FRAME_SIZE);
        if frame_size < 4 {
            frame_size = DEFAULT_FRAME_SIZE;
        }
        let frame_count = wav.frame_count() / frame_size;
        let mut channel = vec![0.0f32; frame_count * frame_size];
        if wav.channel_count() > 0 && frame_count > 0 {
            let mut planner = FftPlanner::<f32>::new();
            let forward = planner.plan_fft_forward(frame_size);
            let inverse = planner.plan_fft_inverse(frame_size);
            let mut spectrum = vec![Complex::new(0.0, 0.0); frame_size];
            let half = frame_size / 2;
            let inv_n = 1.0 / frame_size as f32;
            for (frame_idx, dest) in channel.chunks_exact_mut(frame_size).enumerate() {
                let base = frame_idx * frame_size;
                for (i, bin) in spectrum.iter_mut().enumerate() {
                    *bin = Complex::new(wav.read(0, base + i), 0.0);
                }
                forward.process(&mut spectrum);
                // DC keeps its sign; the Nyquist bin is dropped, as every
                // mipmap level drops it.
                spectrum[0] = Complex::new(spectrum[0].re, 0.0);
                spectrum[half] = Complex::new(0.0, 0.0);
                for k in 1..half {
                    let phase = (MAGNITUDE_PHASE * (k * k) as f64) % std::f64::consts::TAU;
                    let bin = Complex::from_polar(spectrum[k].norm(), phase as f32);
                    spectrum[k] = bin;
                    spectrum[frame_size - k] = bin.conj();
                }
                inverse.process(&mut spectrum);
                for (out, bin) in dest.iter_mut().zip(&spectrum) {
                    *out = bin.re * inv_n;
                }
            }
            let peak = channel.iter().map(|s| s.abs()).fold(0.0, f32::max);
            if peak > 1.0 {
                channel.iter_mut().for_each(|s| *s /= peak);
            }
        }
        let rephased = WavData::new(
            SampleBuffer::from_samples(vec![channel], wav.sample_rate()),
            Some(frame_size),
        );
        Self::from_wav_data(&rephased, sample_rate)
    }

    /// Whether there is anything to read: at least one frame of nonzero size.
    pub fn is_playable(&self) -> bool {
        self.frame_count > 0 && self.frame_size > 0
    }

    /// Read an interpolated sample from mipmap level `level`.
    ///
    /// - `phase` is wrapped modulo 1.0 and linearly interpolated within a
    ///   frame.
    /// - `frame` is clamped to `[0, frame_count - 1]` and linearly
    ///   crossfaded between adjacent frames.
    ///
    #[inline]
    fn read_sample(&self, level: usize, frame: f32, phase: f32) -> f32 {
        if self.frame_count == 0 {
            return 0.0;
        }

        let MipmapLevel {
            samples: buf,
            table_size,
            ..
        } = &self.levels[level];
        let table_size = *table_size;

        // Frame selection — clamp to [0, frame_count - 1].
        let max_frame_f = (self.frame_count - 1) as f32;
        let frame = frame.clamp(0.0, max_frame_f);
        let f0 = frame.floor();
        let f0_idx = f0 as usize;
        let f1_idx = (f0_idx + 1).min(self.frame_count - 1);
        let frame_frac = frame - f0;

        // Phase wrap to [0, 1).
        let phase = phase - phase.floor();
        let idx = phase * table_size as f32;
        let i0 = idx as usize;
        let i0 = if i0 >= table_size { 0 } else { i0 };
        let i1 = if i0 + 1 >= table_size { 0 } else { i0 + 1 };
        let phase_frac = idx - (i0 as f32);

        let base0 = f0_idx * table_size;
        let base1 = f1_idx * table_size;

        let s0a = buf[base0 + i0];
        let s0b = buf[base0 + i1];
        let s0 = s0a + (s0b - s0a) * phase_frac;

        let s1a = buf[base1 + i0];
        let s1b = buf[base1 + i1];
        let s1 = s1a + (s1b - s1a) * phase_frac;

        s0 + (s1 - s0) * frame_frac
    }

    /// The frame `position` (0–5 V across the table) reads, blending between
    /// neighbours.
    #[inline]
    pub fn frame_at(&self, position: f32) -> f32 {
        let last = self.frame_count.saturating_sub(1) as f32;
        position.clamp(0.0, 5.0) / 5.0 * last
    }

    /// Read at `mip`: level `mip.level`, blended toward the next level, or
    /// toward silence past the last, by `mip.next_weight`.
    ///
    /// Allocation-free; safe to call from the audio thread.
    #[inline]
    pub fn read(&self, mip: MipmapRead, frame: f32, phase: f32) -> f32 {
        let sample = self.read_sample(mip.level, frame, phase);
        if mip.next_weight == 0.0 {
            return sample;
        }
        let next = if mip.level + 1 < self.levels.len() {
            self.read_sample(mip.level + 1, frame, phase)
        } else {
            0.0
        };
        sample + (next - sample) * mip.next_weight
    }

    /// The levels to read at playback frequency `freq` in Hz: the brightest
    /// level whose harmonics all stay below Nyquist, fading over the last
    /// [`FADE_OCTAVES`] below its limit into the next. Only the magnitude
    /// matters, since through-zero FM plays backwards with the same spectrum.
    ///
    /// Allocation-free; safe to call from the audio thread.
    #[inline]
    pub fn mipmap_for_freq(&self, freq: f32) -> MipmapRead {
        if freq.is_nan() {
            return MipmapRead::default();
        }
        let log_freq = freq.abs().log2();
        let level = self
            .levels
            .iter()
            .position(|level| log_freq < level.limit)
            .unwrap_or(self.levels.len() - 1);
        let fade_start = self.levels[level].limit - FADE_OCTAVES;
        MipmapRead {
            level,
            next_weight: ((log_freq - fade_start) / FADE_OCTAVES).clamp(0.0, 1.0),
        }
    }
}

/// A [`PreparedWavetable`] shared between every module that plays the same
/// table, and between a module and the one that replaces it in a patch update.
/// Its last holder is a module dropped off the audio thread, so the table is
/// freed there too.
#[derive(Debug, Clone)]
pub struct SharedWavetable(Arc<PreparedWavetable>);

/// Tables [`SharedWavetable::of`] can hand out again. Weak on both sides: an
/// entry never keeps a table alive, and is reusable only while some module
/// still holds its table.
static SHARED: Mutex<Vec<SharedEntry>> = Mutex::new(Vec::new());

struct SharedEntry {
    wav: Weak<WavData>,
    sample_rate: f32,
    kind: TableKind,
    table: Weak<PreparedWavetable>,
}

/// What a [`SharedWavetable`] keeps of its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TableKind {
    /// The waveforms as written ([`PreparedWavetable::from_wav_data`]).
    Waveform,
    /// Each harmonic's level alone ([`PreparedWavetable::from_magnitudes`]).
    Magnitudes,
}

impl SharedWavetable {
    /// `wav` prepared for an engine at `sample_rate`, reusing the table a
    /// module already holds for the same file data and rate. Every patch
    /// update prepares every module afresh, and preparing a large table takes
    /// hundreds of milliseconds. Main thread only.
    pub fn of(wav: &Arc<WavData>, sample_rate: f32) -> Self {
        Self::of_kind(wav, sample_rate, TableKind::Waveform)
    }

    /// [`SharedWavetable::of`], keeping what `kind` names of the file.
    pub fn of_kind(wav: &Arc<WavData>, sample_rate: f32, kind: TableKind) -> Self {
        let mut shared = SHARED.lock().unwrap_or_else(PoisonError::into_inner);
        shared.retain(|e| e.wav.strong_count() > 0 && e.table.strong_count() > 0);
        // A live entry's allocation cannot be reused, so equal pointers mean
        // the same file data.
        let found = shared.iter().find_map(|e| {
            (std::ptr::eq(e.wav.as_ptr(), Arc::as_ptr(wav))
                && e.sample_rate == sample_rate
                && e.kind == kind)
                .then(|| e.table.upgrade())
                .flatten()
        });
        if let Some(table) = found {
            return Self(table);
        }
        let table = Arc::new(match kind {
            TableKind::Waveform => PreparedWavetable::from_wav_data(wav, sample_rate),
            TableKind::Magnitudes => PreparedWavetable::from_magnitudes(wav, sample_rate),
        });
        shared.push(SharedEntry {
            wav: Arc::downgrade(wav),
            sample_rate,
            kind,
            table: Arc::downgrade(&table),
        });
        Self(table)
    }
}

#[cfg(test)]
impl From<PreparedWavetable> for SharedWavetable {
    fn from(table: PreparedWavetable) -> Self {
        Self(Arc::new(table))
    }
}

impl Deref for SharedWavetable {
    type Target = PreparedWavetable;

    fn deref(&self) -> &PreparedWavetable {
        &self.0
    }
}

/// Holds no cables. Every walk is a no-op, so a patch update costs the audio
/// thread nothing however large the table is.
impl Connect for SharedWavetable {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, _patch: &Patch) {}
    fn collect_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<CableSource>) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn expand_lanes(&mut self, _expansion: &LaneExpansion) {}
    fn mark_glides(&mut self, _old: Option<&Self>, _generation: u64, _ids: &dyn PreviousIds) {}
}

/// How many spectrum bins level `level` keeps: half the frame at level 0,
/// halving at each level after. The kept bins are harmonics `0..cutoff`.
#[inline]
fn level_cutoff(frame_size: usize, level: usize) -> usize {
    frame_size / (2usize << level)
}

/// Samples per frame level `level` stores: `frame_size * OVERSAMPLE` for the
/// first [`FULL_SIZE_LEVELS`], halving with each level after down to
/// [`MIN_LEVEL_TABLE`], and never more than level 0's.
#[inline]
fn level_table_size(frame_size: usize, level: usize) -> usize {
    let full = frame_size * OVERSAMPLE;
    let halvings = level.saturating_sub(FULL_SIZE_LEVELS - 1);
    (full >> halvings).max(MIN_LEVEL_TABLE).min(full)
}

/// Floor(log2(n)) for n >= 1. Returns 0 for n == 0.
#[inline]
fn integer_log2(n: usize) -> usize {
    if n <= 1 {
        return 0;
    }
    (usize::BITS - 1 - n.leading_zeros()) as usize
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    fn make_sine_frame(size: usize, phase_offset: f32) -> Vec<f32> {
        (0..size)
            .map(|i| (TAU * (i as f32 / size as f32) + phase_offset).sin())
            .collect()
    }

    fn make_cosine_frame(size: usize) -> Vec<f32> {
        (0..size)
            .map(|i| (TAU * (i as f32 / size as f32)).cos())
            .collect()
    }

    #[test]
    fn single_sine_frame_prepares_correctly() {
        let size = 2048;
        let samples = vec![make_sine_frame(size, 0.0)];
        let wav = WavData::new(SampleBuffer::from_samples(samples, 48000.0), Some(size));
        let prep = PreparedWavetable::from_wav_data(&wav, 48000.0);

        assert_eq!(prep.frame_count, 1);
        assert_eq!(prep.frame_size, size);
        // Bandwidths of 1023, 511, ... down to 1 harmonic: log2(2048) - 1 levels.
        assert_eq!(prep.levels.len(), 10);

        // Sine starts at 0.
        let s0 = prep.read_sample(0, 0.0, 0.0);
        assert!(s0.abs() < 1e-4, "expected ~0 at phase 0, got {s0}");

        // Quarter-cycle of sine is +1.
        let s_quarter = prep.read_sample(0, 0.0, 0.25);
        assert!(
            (s_quarter - 1.0).abs() < 1e-3,
            "expected ~1.0 at phase 0.25, got {s_quarter}"
        );

        // Sine fundamental is bin 1, far below any mipmap cutoff, so level 1
        // must be nearly identical to level 0.
        let s0_l1 = prep.read_sample(1, 0.0, 0.0);
        let s_quarter_l1 = prep.read_sample(1, 0.0, 0.25);
        assert!(s0_l1.abs() < 1e-3, "level1 phase 0: {s0_l1}");
        assert!(
            (s_quarter_l1 - 1.0).abs() < 1e-3,
            "level1 phase 0.25: {s_quarter_l1}"
        );
    }

    /// Every level past the full-size ones reads its top harmonic at least
    /// `8 * OVERSAMPLE` samples per cycle, whatever the frame size, and the
    /// darker levels store less than level 0.
    #[test]
    fn levels_shrink_and_read_their_top_harmonic_finely() {
        for size in [4096, 2048, 600, 256, 4] {
            let levels = integer_log2(size) - 1;
            let full = level_table_size(size, 0);
            assert_eq!(full, size * OVERSAMPLE);
            for level in FULL_SIZE_LEVELS - 1..levels {
                let table = level_table_size(size, level);
                let top = level_cutoff(size, level) - 1;
                assert!(
                    table >= 8 * OVERSAMPLE * top,
                    "{size}-sample frame, level {level}: {table} samples for harmonic {top}"
                );
                assert!(table <= full);
            }
        }
        let stored: usize = (0..10).map(|level| level_table_size(2048, level)).sum();
        assert!(stored * 2 < 10 * level_table_size(2048, 0));
    }

    /// The darkest level, the fundamental alone in the smallest table, reads
    /// a sine as cleanly as level 0.
    #[test]
    fn darkest_level_reads_a_clean_sine() {
        let prep = prepared(2048, 48000.0);
        let last = prep.levels.len() - 1;
        assert_eq!(prep.levels[last].table_size, MIN_LEVEL_TABLE);
        for i in 0..256 {
            let phase = i as f32 / 256.0 + 0.001;
            let want = (TAU * phase).sin();
            let got = prep.read_sample(last, 0.0, phase);
            assert!((got - want).abs() < 1e-5, "phase {phase}: {got} vs {want}");
        }
    }

    #[test]
    fn multi_frame_crossfades_between_frames() {
        let size = 2048;
        let mut channel: Vec<f32> = Vec::with_capacity(size * 2);
        channel.extend(make_sine_frame(size, 0.0));
        channel.extend(make_cosine_frame(size));
        let wav = WavData::new(
            SampleBuffer::from_samples(vec![channel], 48000.0),
            Some(size),
        );
        let prep = PreparedWavetable::from_wav_data(&wav, 48000.0);

        assert_eq!(prep.frame_count, 2);

        // At phase 0.25: sine = +1, cosine = 0. Midpoint ~= 0.5.
        let mid = prep.read_sample(0, 0.5, 0.25);
        assert!((mid - 0.5).abs() < 5e-3, "expected ~0.5 midway, got {mid}");

        // At frame=0, phase=0.25 should still be ~1.0 (sine).
        let f0 = prep.read_sample(0, 0.0, 0.25);
        assert!((f0 - 1.0).abs() < 1e-3, "frame 0 phase 0.25: {f0}");

        // At frame=1, phase=0.0 should be ~1.0 (cosine at 0).
        let f1 = prep.read_sample(0, 1.0, 0.0);
        assert!((f1 - 1.0).abs() < 1e-3, "frame 1 phase 0: {f1}");
    }

    #[test]
    fn mipmap_attenuates_high_frequency_content() {
        let size = 2048;
        // Put a cosine at bin (size/2 - 2) — high, above the level-1 cutoff
        // of size/4 = 512.
        let bin = size / 2 - 2;
        let freq_norm = bin as f32 / size as f32;
        let channel: Vec<f32> = (0..size)
            .map(|i| (TAU * freq_norm * i as f32).cos())
            .collect();
        let wav = WavData::new(
            SampleBuffer::from_samples(vec![channel], 48000.0),
            Some(size),
        );
        let prep = PreparedWavetable::from_wav_data(&wav, 48000.0);

        let rms = |level: usize| -> f32 {
            let buf = &prep.levels[level].samples;
            let sum_sq: f32 = buf.iter().map(|x| x * x).sum();
            (sum_sq / buf.len() as f32).sqrt()
        };

        let rms0 = rms(0);
        let rms1 = rms(1);
        assert!(rms0 > 0.1, "level 0 RMS too low: {rms0}");
        assert!(
            rms1 < rms0 * 0.01,
            "expected level 1 to zero out the high bin; rms0={rms0} rms1={rms1}"
        );
    }

    fn prepared(size: usize, sample_rate: f32) -> PreparedWavetable {
        let wav = WavData::new(
            SampleBuffer::from_samples(vec![make_sine_frame(size, 0.0)], sample_rate),
            Some(size),
        );
        PreparedWavetable::from_wav_data(&wav, sample_rate)
    }

    #[test]
    fn mipmap_for_freq_picks_correct_level() {
        // A 2048-sample frame at 48 kHz: level `l` keeps harmonics up to
        // 1024 / 2^l - 1, so it plays alias-free below 24000 / (1024 / 2^l - 1) Hz.
        let prep = prepared(2048, 48000.0);
        let level = |freq: f32| prep.mipmap_for_freq(freq).level;
        assert_eq!(level(10.0), 0);
        assert_eq!(level(46.0), 1);
        assert_eq!(level(100.0), 3);
        assert_eq!(level(200.0), 4);
        assert_eq!(level(10000.0), 9);
        // Level 9, the last, keeps the fundamental alone, so it plays up to
        // Nyquist and is silent past it.
        assert_eq!(level(15000.0), 9);
        assert_eq!(level(23999.0), 9);
        for freq in [30000.0, f32::INFINITY] {
            let mip = prep.mipmap_for_freq(freq);
            assert_eq!(
                mip,
                MipmapRead {
                    level: 9,
                    next_weight: 1.0
                }
            );
            assert_eq!(prep.read(mip, 0.0, 0.25), 0.0);
        }
        assert_eq!(prep.mipmap_for_freq(f32::NAN), MipmapRead::default());
        assert_eq!(prep.mipmap_for_freq(0.0), MipmapRead::default());
    }

    /// Every level keeps the fundamental, and every level read has all its
    /// harmonics below Nyquist, whatever the frame size.
    #[test]
    fn levels_read_are_alias_free_and_keep_the_fundamental() {
        let sample_rate = 48000.0;
        let nyquist = sample_rate / 2.0;
        for size in [2048, 600, 256, 4] {
            let prep = prepared(size, sample_rate);
            for level in 0..prep.levels.len() {
                assert!(
                    level_cutoff(size, level) >= 2,
                    "{size}-sample frame: level {level} drops the fundamental"
                );
            }
            let mut freq = 1.0f32;
            while freq < nyquist {
                let mip = prep.mipmap_for_freq(freq);
                let next = (mip.next_weight > 0.0 && mip.level + 1 < prep.levels.len())
                    .then_some(mip.level + 1);
                for level in std::iter::once(mip.level).chain(next) {
                    let top = (level_cutoff(size, level) - 1) as f32 * freq;
                    assert!(
                        top < nyquist,
                        "{size}-sample frame at {freq} Hz reads level {level}, whose top harmonic lands at {top} Hz"
                    );
                }
                freq *= 1.005;
            }
        }
    }

    /// The blend is continuous in frequency: it reaches the next level
    /// exactly where that level takes over, and is untouched below the fade.
    #[test]
    fn blend_is_continuous_across_levels() {
        let prep = prepared(2048, 48000.0);
        for level in 0..prep.levels.len() - 1 {
            let limit = prep.levels[level].limit;
            let below = prep.mipmap_for_freq(f32::exp2(limit - 1e-4));
            assert_eq!(below.level, level);
            assert!(
                below.next_weight > 0.999,
                "{below:?} just below level {level}'s limit"
            );
            let above = prep.mipmap_for_freq(f32::exp2(limit + 1e-4));
            assert_eq!(above.level, level + 1);
            assert!(
                above.next_weight < 1e-3,
                "{above:?} just above level {level}'s limit"
            );
            let before_fade = prep.mipmap_for_freq(f32::exp2(limit - FADE_OCTAVES - 1e-3));
            assert_eq!(
                before_fade,
                MipmapRead {
                    level,
                    next_weight: 0.0
                }
            );
        }
    }

    #[test]
    fn mipmap_uses_frequency_magnitude() {
        let prep = prepared(2048, 48000.0);
        // Backwards (negative-frequency) playback from through-zero FM has
        // the same magnitude spectrum, so it must read the same band-limited
        // levels as forward playback at the same speed.
        for f in [100.0, 200.0, 5000.0, 10000.0, 96000.0] {
            assert_eq!(
                prep.mipmap_for_freq(-f),
                prep.mipmap_for_freq(f),
                "levels for -{f} Hz must match +{f} Hz"
            );
        }
        assert!(prep.mipmap_for_freq(-5000.0).level > 0);
    }

    fn sine_wav() -> Arc<WavData> {
        Arc::new(WavData::new(
            SampleBuffer::from_samples(vec![make_sine_frame(256, 0.0)], 48000.0),
            Some(256),
        ))
    }

    /// A patch update prepares every module afresh; one that plays the same
    /// file data at the same rate gets the table already built.
    #[test]
    fn shared_table_is_reused_for_the_same_file_and_rate() {
        let wav = sine_wav();
        let held = SharedWavetable::of(&wav, 48000.0);
        assert!(Arc::ptr_eq(&held.0, &SharedWavetable::of(&wav, 48000.0).0));
        assert!(!Arc::ptr_eq(&held.0, &SharedWavetable::of(&wav, 44100.0).0));
        // A reloaded file is new file data, whatever its contents.
        assert!(!Arc::ptr_eq(
            &held.0,
            &SharedWavetable::of(&sine_wav(), 48000.0).0
        ));
    }

    /// The cache never keeps a table alive: one no module holds is built again.
    #[test]
    fn shared_table_is_freed_with_its_last_holder() {
        let wav = sine_wav();
        let table = Arc::downgrade(&SharedWavetable::of(&wav, 48000.0).0);
        assert_eq!(table.strong_count(), 0);
    }

    #[test]
    fn integer_log2_matches_expected() {
        assert_eq!(integer_log2(0), 0);
        assert_eq!(integer_log2(1), 0);
        assert_eq!(integer_log2(2), 1);
        assert_eq!(integer_log2(3), 1);
        assert_eq!(integer_log2(4), 2);
        assert_eq!(integer_log2(2048), 11);
        assert_eq!(integer_log2(4096), 12);
    }

    #[test]
    fn fallback_frame_size_when_metadata_missing_or_too_short() {
        let size = 2048;
        let channel = make_sine_frame(size, 0.0);
        for frame_size in [None, Some(3)] {
            let wav = WavData::new(
                SampleBuffer::from_samples(vec![channel.clone()], 48000.0),
                frame_size,
            );
            let prep = PreparedWavetable::from_wav_data(&wav, 48000.0);
            assert_eq!(prep.frame_size, DEFAULT_FRAME_SIZE);
        }
    }

    #[test]
    fn sub_frame_size_wav_produces_silent_table() {
        // Wav with fewer samples than fallback frame_size — should not panic,
        // should be silent.
        let samples = vec![vec![0.5f32; 100]]; // single channel, 100 samples, frame_size=2048 fallback
        let wav = WavData::new(SampleBuffer::from_samples(samples, 48000.0), None);
        let prep = PreparedWavetable::from_wav_data(&wav, 48000.0);
        assert_eq!(prep.frame_count, 0);
        // read_sample should return silence without panicking.
        assert_eq!(prep.read_sample(0, 0.0, 0.0), 0.0);
        assert_eq!(prep.read_sample(5, 0.5, 0.5), 0.0);
    }
}
