//! Short-time Fourier transform for two sides, one sample in and one out per
//! call: every hop a side's last frame is windowed, transformed, handed to
//! the caller as a spectrum to rewrite, and overlap-added back.

use rustfft::num_complex::Complex;

use crate::fft::{FftPair, fft_pair};

/// Frames overlap by this factor: the hop is `size / OVERLAP`.
const OVERLAP: usize = 4;

/// Frame length the frame size is rounded up from, so the frequency
/// resolution and the latency stay close at every engine rate and no hop is
/// shorter than a quarter of it.
const FRAME_SECONDS: f32 = 0.085;

/// Frame size for an engine rate: the power of two at or above
/// [`FRAME_SECONDS`].
fn frame_size(sample_rate: f32) -> usize {
    ((sample_rate * FRAME_SECONDS) as usize).next_power_of_two()
}

#[derive(Default)]
struct Side {
    /// The last `size` input samples; `pos` is the oldest.
    input: Vec<f32>,
    /// Overlap-added output, read and cleared at `pos`.
    output: Vec<f32>,
    pos: usize,
    /// Samples until this side's next frame.
    countdown: usize,
}

/// Empty until [`Stft::allocate`]; an empty transform outputs silence.
#[derive(Default)]
pub(super) struct Stft {
    plans: Option<FftPair>,
    /// Square root of a periodic Hann window, applied before the forward
    /// transform and again after the inverse.
    window: Box<[f32]>,
    /// Undoes the unnormalised inverse and the summed squared windows.
    norm: f32,
    sides: [Side; 2],
    frame: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
}

impl Stft {
    /// Size every buffer for `sample_rate`. Main thread only.
    pub(super) fn allocate(&mut self, sample_rate: f32) {
        let size = frame_size(sample_rate);
        let plans = fft_pair(size);
        let hop = size / OVERLAP;
        self.frame = vec![Complex::default(); size];
        self.scratch = vec![Complex::default(); plans.scratch_len()];
        self.window = (0..size)
            .map(|i| (std::f32::consts::PI * i as f32 / size as f32).sin())
            .collect();
        self.norm = 1.0 / (size as f32 * (OVERLAP / 2) as f32);
        for (i, side) in self.sides.iter_mut().enumerate() {
            side.input = vec![0.0; size];
            side.output = vec![0.0; size];
            side.pos = 0;
            // The sides transform half a hop apart, so no sample pays for
            // both.
            side.countdown = hop + i * hop / 2;
        }
        self.plans = Some(plans);
    }

    /// Samples in a frame, which is also the latency in samples.
    pub(super) fn size(&self) -> usize {
        self.frame.len()
    }

    /// Samples between two frames of one side.
    pub(super) fn hop(&self) -> usize {
        self.size() / OVERLAP
    }

    /// Bins handed to `rewrite`: DC to Nyquist inclusive.
    pub(super) fn bins(&self) -> usize {
        self.size() / 2 + 1
    }

    /// Push `x` into `side` and pop its output from one frame earlier. When
    /// the side's frame falls due, `rewrite` gets its spectrum and leaves the
    /// spectrum to resynthesise.
    #[inline]
    pub(super) fn tick(
        &mut self,
        side: usize,
        x: f32,
        rewrite: impl FnOnce(&mut [Complex<f32>]),
    ) -> f32 {
        let Self {
            plans,
            window,
            norm,
            sides,
            frame,
            scratch,
        } = self;
        let Some(plans) = plans else {
            return 0.0;
        };
        let size = frame.len();
        let side = &mut sides[side];

        side.input[side.pos] = x;
        let out = side.output[side.pos];
        side.output[side.pos] = 0.0;
        side.pos = (side.pos + 1) % size;

        side.countdown -= 1;
        if side.countdown == 0 {
            side.countdown = size / OVERLAP;
            let (newest, oldest) = side.input.split_at(side.pos);
            for ((bin, x), w) in frame
                .iter_mut()
                .zip(oldest.iter().chain(newest))
                .zip(window.iter())
            {
                *bin = Complex::new(x * w, 0.0);
            }
            plans.forward.process_with_scratch(frame, scratch);

            let half = size / 2;
            rewrite(&mut frame[..=half]);
            for k in 1..half {
                frame[size - k] = frame[k].conj();
            }
            plans.inverse.process_with_scratch(frame, scratch);

            let (head, tail) = side.output.split_at_mut(side.pos);
            for ((out, bin), w) in tail
                .iter_mut()
                .chain(head)
                .zip(frame.iter())
                .zip(window.iter())
            {
                *out += bin.re * w * *norm;
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_untouched_spectrum_returns_the_input_one_frame_late() {
        for sample_rate in [44_100.0, 48_000.0, 96_000.0, 192_000.0, 384_000.0] {
            let mut stft = Stft::default();
            stft.allocate(sample_rate);
            let size = stft.size();
            let input = |n: usize| ((n * 37 % 101) as f32 / 50.0 - 1.0) * 3.0;
            for n in 0..size * 6 {
                for side in 0..2 {
                    let out = stft.tick(side, input(n + side), |_| {});
                    // The first frames of a cold start are only partly
                    // overlapped.
                    if n >= size * 2 {
                        let expected = input(n + side - size);
                        assert!(
                            (out - expected).abs() < 1e-3,
                            "{sample_rate} Hz, side {side}, sample {n}: {out} vs {expected}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn an_unallocated_transform_is_silent() {
        let mut stft = Stft::default();
        assert_eq!(stft.tick(0, 1.0, |_| {}), 0.0);
    }
}
