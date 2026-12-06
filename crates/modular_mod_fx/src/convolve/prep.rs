//! Main-thread preparation of an impulse response: resampled to the engine
//! rate, shaped by the module's params, and cut into the partition spectra
//! [`Convolver`](super::engine::Convolver) reads. Allocates freely.

use std::f64::consts::PI;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, Mutex, PoisonError, Weak};

use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};

use super::engine::{HEAD, STAGES, StageLayout};
use modular_runtime::types::WavData;

/// The longest response used, in seconds; a longer file is cut here.
pub(super) const MAX_IR_SECONDS: f64 = 20.0;

/// Longest fade applied where `length` cuts the response, in seconds.
const MAX_CUT_FADE_SECONDS: f64 = 0.25;

/// Zero crossings on each side of the resampling kernel's centre.
const SINC_ZEROS: f64 = 16.0;

/// Resampling kernel table entries per input sample.
const KERNEL_STEPS: f64 = 512.0;

/// Gain the response gives pink noise, whose spectrum is close to most
/// music's: about 6 dB down, leaving headroom for the peaks of a long tail.
pub(super) const LEVEL: f64 = 0.5;

/// Smallest FFT [`normalize`] measures the response with.
const MIN_LEVEL_FFT: usize = 1 << 14;

/// Band over which [`normalize`] weighs the response, in Hz.
const LEVEL_BAND: (f64, f64) = (20.0, 20_000.0);

/// How the module's params shape the file's response.
#[derive(Clone, Copy, PartialEq)]
pub(super) struct IrShape {
    pub length_s: Option<f64>,
    pub reverse: bool,
}

/// Responses [`shaped`] keeps for reuse, most recently used last.
static SHAPED: Mutex<Vec<Shaped>> = Mutex::new(Vec::new());

/// How many responses [`SHAPED`] keeps.
const SHAPED_CAPACITY: usize = 8;

struct Shaped {
    wav: Weak<WavData>,
    sample_rate: f32,
    shape: IrShape,
    ir: Arc<PreparedIr>,
}

/// `wav`'s response shaped for an engine at `sample_rate`, reusing the one
/// built last time for the same file, rate and shape: every patch update
/// prepares every module afresh, and shaping a long response takes tens of
/// milliseconds. Main thread only.
pub(super) fn shaped(wav: &Arc<WavData>, sample_rate: f32, shape: &IrShape) -> Arc<PreparedIr> {
    let mut cache = SHAPED.lock().unwrap_or_else(PoisonError::into_inner);
    cache.retain(|s| s.wav.strong_count() > 0);
    // A live entry's allocation cannot be reused, so equal pointers mean the
    // same file data.
    let found = cache.iter().position(|s| {
        std::ptr::eq(s.wav.as_ptr(), Arc::as_ptr(wav))
            && s.sample_rate == sample_rate
            && s.shape == *shape
    });
    if let Some(i) = found {
        let entry = cache.remove(i);
        let ir = Arc::clone(&entry.ir);
        cache.push(entry);
        return ir;
    }
    let ir = Arc::new(PreparedIr::new(wav, sample_rate, shape));
    if cache.len() == SHAPED_CAPACITY {
        cache.remove(0);
    }
    cache.push(Shaped {
        wav: Arc::downgrade(wav),
        sample_rate,
        shape: *shape,
        ir: Arc::clone(&ir),
    });
    ir
}

/// One FFT stage's slice of the response.
#[derive(Clone)]
pub(super) struct StageIr {
    pub layout: StageLayout,
    pub fft: Arc<dyn Fft<f32>>,
    pub ifft: Arc<dyn Fft<f32>>,
    /// Per side, `partitions × (block + 1)` bins: each partition's
    /// non-negative frequencies, zero-padded to `2 × block` before the FFT.
    pub spectra: [Vec<Complex<f32>>; 2],
    /// Partitions holding any non-zero tap; silent ones are skipped.
    pub active: Vec<bool>,
}

/// An impulse response ready for the audio thread.
#[derive(Clone)]
pub(super) struct PreparedIr {
    /// Per side, the first [`HEAD`] taps, reversed, convolved directly.
    pub head: [[f32; HEAD]; 2],
    pub stages: Vec<StageIr>,
    /// Taps per side: how long the response rings after its last input.
    pub len: usize,
    /// Fingerprint of the taps; equal responses have equal keys.
    pub key: u64,
}

impl PreparedIr {
    /// Shape `wav`'s response for an engine running at `sample_rate`. A mono
    /// file serves both sides; a file with more channels uses its first two.
    /// Only the file's first [`MAX_IR_SECONDS`] are read, and non-finite
    /// samples read as silence. The level is set on those seconds, so
    /// `length` shortens the response without changing its gain.
    pub(super) fn new(wav: &WavData, sample_rate: f32, shape: &IrShape) -> Self {
        let from = f64::from(wav.sample_rate());
        let rate = f64::from(sample_rate);
        // The resampling kernel reads this far past the last kept sample.
        let read = (MAX_IR_SECONDS * from + resample_reach(from, rate)).ceil() as usize;
        let side = |c: usize| -> Vec<f32> {
            let channel = wav.channel(c);
            channel[..channel.len().min(read)]
                .iter()
                .map(|&x| if x.is_finite() { x } else { 0.0 })
                .collect()
        };
        let sides = match wav.channel_count() {
            0 => [Vec::new(), Vec::new()],
            1 => [side(0), side(0)],
            _ => [side(0), side(1)],
        };
        let mut sides = sides.map(|side| resample(&side, from, rate));
        let max_len = (MAX_IR_SECONDS * rate) as usize;
        cut(&mut sides, max_len, rate);
        normalize(&mut sides, rate);

        if let Some(seconds) = shape.length_s {
            cut(
                &mut sides,
                ((seconds * rate).round() as usize).min(max_len),
                rate,
            );
        }
        if shape.reverse {
            for side in &mut sides {
                side.reverse();
            }
        }
        Self::from_taps(&sides)
    }

    /// Partition `taps` (one response per side, equal lengths) into the
    /// head and FFT stages.
    pub(super) fn from_taps(taps: &[Vec<f32>; 2]) -> Self {
        let len = taps[0].len().max(taps[1].len());
        let tap = |side: usize, i: usize| taps[side].get(i).copied().unwrap_or(0.0);
        let mut hasher = DefaultHasher::new();
        for side in taps {
            side.len().hash(&mut hasher);
            for x in side {
                x.to_bits().hash(&mut hasher);
            }
        }

        let mut head = [[0.0; HEAD]; 2];
        for (side, head) in head.iter_mut().enumerate() {
            for (j, h) in head.iter_mut().enumerate() {
                *h = tap(side, HEAD - 1 - j);
            }
        }

        let mut planner = FftPlanner::<f32>::new();
        let mut stages = Vec::new();
        for (index, &(block, start)) in STAGES.iter().enumerate() {
            if len <= start {
                break;
            }
            let end = STAGES
                .get(index + 1)
                .map_or(len, |&(_, next)| next.min(len));
            let partitions = (end - start).div_ceil(block);
            let size = 2 * block;
            let fft = planner.plan_fft_forward(size);
            let ifft = planner.plan_fft_inverse(size);
            let bins = block + 1;
            let mut spectra = [
                vec![Complex::default(); partitions * bins],
                vec![Complex::default(); partitions * bins],
            ];
            let mut active = vec![false; partitions];
            let mut buf = vec![Complex::default(); size];
            for p in 0..partitions {
                for (side, spectrum) in spectra.iter_mut().enumerate() {
                    buf.fill(Complex::default());
                    for (i, b) in buf[..block].iter_mut().enumerate() {
                        let t = tap(side, start + p * block + i);
                        active[p] |= t != 0.0;
                        b.re = t;
                    }
                    fft.process(&mut buf);
                    spectrum[p * bins..(p + 1) * bins].copy_from_slice(&buf[..bins]);
                }
            }
            stages.push(StageIr {
                layout: StageLayout {
                    block,
                    start,
                    partitions,
                },
                fft,
                ifft,
                spectra,
                active,
            });
        }
        Self {
            head,
            stages,
            len,
            key: hasher.finish(),
        }
    }
}

/// Scale both sides so pink noise comes out [`LEVEL`] times as loud as it
/// went in, averaged over the sides.
fn normalize(sides: &mut [Vec<f32>; 2], rate: f64) {
    let len = sides[0].len().max(sides[1].len());
    if len == 0 {
        return;
    }
    // Padded so even a short response has bins across the whole band.
    let size = len.max(MIN_LEVEL_FFT).next_power_of_two();
    let fft = FftPlanner::<f64>::new().plan_fft_forward(size);
    let mut buf = vec![Complex::<f64>::default(); size];
    let mut power = vec![0.0; size / 2 + 1];
    for side in sides.iter() {
        buf.fill(Complex::default());
        for (b, &x) in buf.iter_mut().zip(side) {
            b.re = f64::from(x);
        }
        fft.process(&mut buf);
        for (p, b) in power.iter_mut().zip(&buf) {
            *p += b.norm_sqr() / 2.0;
        }
    }
    // Pink noise holds equal power per octave: weight each bin by 1 / f.
    let (lo, hi) = LEVEL_BAND;
    let (mut weighted, mut weights) = (0.0, 0.0);
    for (k, p) in power.iter().enumerate() {
        let f = k as f64 * rate / size as f64;
        if (lo..=hi).contains(&f) {
            weighted += p / f;
            weights += 1.0 / f;
        }
    }
    let gain_squared = weighted / weights;
    if gain_squared > 0.0 && gain_squared.is_finite() {
        let gain = (LEVEL / gain_squared.sqrt()) as f32;
        for x in sides.iter_mut().flatten() {
            *x *= gain;
        }
    }
}

/// Truncate each side longer than `len` samples, fading out its new end.
fn cut(sides: &mut [Vec<f32>; 2], len: usize, rate: f64) {
    let fade = ((len as f64 / 4.0).min(MAX_CUT_FADE_SECONDS * rate)) as usize;
    for side in sides {
        if side.len() > len {
            side.truncate(len);
            fade_out(side, fade);
        }
    }
}

/// Raised-cosine fade over the last `len` samples.
fn fade_out(side: &mut [f32], len: usize) {
    let n = side.len();
    let len = len.min(n);
    for i in 0..len {
        let g = 0.5 * (1.0 + (PI * (i + 1) as f64 / (len + 1) as f64).cos());
        side[n - len + i] *= g as f32;
    }
}

/// How many input samples on each side of an output sample [`resample`]
/// reads.
fn resample_reach(from: f64, to: f64) -> f64 {
    SINC_ZEROS / (to / from).min(1.0)
}

/// Windowed-sinc resampling from `from` Hz to `to` Hz, band-limited to the
/// lower of the two Nyquist frequencies.
fn resample(input: &[f32], from: f64, to: f64) -> Vec<f32> {
    if input.is_empty() || from <= 0.0 || from == to {
        return input.to_vec();
    }
    let step = from / to;
    let cutoff = (to / from).min(1.0);
    let half_width = resample_reach(from, to);
    // The kernel's right half, tabulated finely enough that linear
    // interpolation between entries is far below the f32 noise floor.
    let table_len = (half_width * KERNEL_STEPS).ceil() as usize + 2;
    let table: Vec<f64> = (0..table_len)
        .map(|i| {
            let d = i as f64 / KERNEL_STEPS;
            let arg = cutoff * d;
            let sinc = if arg == 0.0 {
                1.0
            } else {
                (PI * arg).sin() / (PI * arg)
            };
            // Blackman window over the kernel's span, zero past it.
            let w = (0.5 * (1.0 + d / half_width)).min(1.0);
            let window = 0.42 - 0.5 * (2.0 * PI * w).cos() + 0.08 * (4.0 * PI * w).cos();
            cutoff * sinc * window
        })
        .collect();
    let kernel = |d: f64| {
        let x = d.abs() * KERNEL_STEPS;
        let i = x as usize;
        if i + 1 >= table_len {
            return 0.0;
        }
        let frac = x - i as f64;
        table[i] + (table[i + 1] - table[i]) * frac
    };
    let out_len = (input.len() as f64 / step).ceil() as usize;
    (0..out_len)
        .map(|n| {
            let centre = n as f64 * step;
            let lo = (centre - half_width).ceil().max(0.0) as usize;
            let hi = ((centre + half_width).floor() as usize).min(input.len() - 1);
            let sum: f64 = (lo..=hi)
                .map(|i| f64::from(input[i]) * kernel(centre - i as f64))
                .sum();
            sum as f32
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampling_keeps_a_low_tone() {
        let from = 96000.0;
        let to = 48000.0;
        let tone = |rate: f64, n: usize| (2.0 * PI * 1000.0 * n as f64 / rate).sin() as f32;
        let input: Vec<f32> = (0..9600).map(|n| tone(from, n)).collect();
        let out = resample(&input, from, to);
        assert_eq!(out.len(), 4800);
        for (n, &y) in out.iter().enumerate().skip(100).take(4600) {
            assert!((y - tone(to, n)).abs() < 1e-3, "sample {n}: {y}");
        }
    }

    #[test]
    fn partitions_cover_the_response() {
        let taps = vec![1.0; 20000];
        let ir = PreparedIr::from_taps(&[taps.clone(), taps]);
        let layouts: Vec<_> = ir.stages.iter().map(|s| s.layout).collect();
        assert_eq!(layouts.len(), 3);
        let last = layouts[2];
        assert!(last.start + last.partitions * last.block >= 20000);
        for pair in layouts.windows(2) {
            assert_eq!(
                pair[0].start + pair[0].partitions * pair[0].block,
                pair[1].start
            );
        }
    }
}
