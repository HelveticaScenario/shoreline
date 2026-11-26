//! Zero-latency stereo partitioned convolution.
//!
//! The first [`HEAD`] taps run as a direct FIR. The rest run in uniformly
//! partitioned overlap-save FFT stages of growing block size ([`STAGES`]).
//! Every stage advances on the head's [`HEAD`]-sample tick; a stage whose
//! block spans `n` ticks spreads its spectral multiply-adds over those `n`
//! ticks and inverse-transforms on the last, so no single sample carries a
//! whole stage's work. That costs it `block - HEAD` samples of slack, which
//! a stage starting at least `2 × block` into the response absorbs.
//!
//! Both sides share one complex FFT: left in the real part, right in the
//! imaginary part. The input spectrum is split into the two sides' spectra
//! before it enters the delay line, each side is multiplied by its own
//! response, and the two products recombine into one spectrum whose inverse
//! holds left in the real part and right in the imaginary part.
//!
//! [`Convolver::process`] never allocates; buffers are sized in
//! [`Convolver::new`] on the main thread.

use rustfft::num_complex::Complex;

use super::prep::{PreparedIr, StageIr};

/// Taps convolved directly, and the tick every stage advances on.
pub(super) const HEAD: usize = 64;

/// `(block, start)` of each FFT stage: its block size and the tap it starts
/// at. Each stage ends where the next starts; the last runs to the end of
/// the response.
pub(super) const STAGES: [(usize, usize); 3] = [(HEAD, HEAD), (512, 1024), (4096, 8192)];

/// The shape of one FFT stage, which sizes its runtime buffers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct StageLayout {
    pub block: usize,
    pub start: usize,
    pub partitions: usize,
}

/// One FFT stage's runtime state.
#[derive(Clone)]
struct Stage {
    layout: StageLayout,
    /// Per side, the last `partitions` input block spectra, `block + 1`
    /// bins each, as a ring whose newest entry is `newest`.
    fdl: [Vec<Complex<f32>>; 2],
    newest: usize,
    /// Per side, the products summed so far this period.
    acc: [Vec<Complex<f32>>; 2],
    /// `2 × block` complex samples for the forward and inverse transforms.
    work: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
}

/// Runtime state of a convolution, sized for one set of stage layouts.
#[derive(Clone)]
pub(super) struct Convolver {
    /// Per side, the last [`HEAD`] inputs written twice, at `i` and
    /// `i + HEAD`, so the newest [`HEAD`] always lie in one slice.
    head_ring: [[f32; 2 * HEAD]; 2],
    /// Per side, the input history every stage reads its blocks from.
    history: [Vec<f32>; 2],
    /// Per side, output already computed by the stages, by sample time.
    out: [Vec<f32>; 2],
    stages: Vec<Stage>,
    /// Samples processed.
    time: usize,
}

impl Default for Convolver {
    /// No buffers: fits no response.
    fn default() -> Self {
        Self {
            head_ring: [[0.0; 2 * HEAD]; 2],
            history: Default::default(),
            out: Default::default(),
            stages: Vec::new(),
            time: 0,
        }
    }
}

impl Convolver {
    /// Buffers for `ir`'s layout. Main thread only.
    pub fn new(ir: &PreparedIr) -> Self {
        let stages: Vec<Stage> = ir
            .stages
            .iter()
            .map(|s| {
                let StageLayout {
                    block, partitions, ..
                } = s.layout;
                let bins = block + 1;
                Stage {
                    layout: s.layout,
                    fdl: [
                        vec![Complex::default(); partitions * bins],
                        vec![Complex::default(); partitions * bins],
                    ],
                    newest: 0,
                    acc: [
                        vec![Complex::default(); bins],
                        vec![Complex::default(); bins],
                    ],
                    work: vec![Complex::default(); 2 * block],
                    scratch: vec![
                        Complex::default();
                        s.fft
                            .get_inplace_scratch_len()
                            .max(s.ifft.get_inplace_scratch_len())
                    ],
                }
            })
            .collect();
        let history_len = stages
            .iter()
            .map(|s| 2 * s.layout.block)
            .max()
            .unwrap_or(1)
            .next_power_of_two();
        let out_len = stages
            .iter()
            .map(|s| s.layout.start + s.layout.block + HEAD)
            .max()
            .unwrap_or(1)
            .next_power_of_two();
        Self {
            head_ring: [[0.0; 2 * HEAD]; 2],
            history: [vec![0.0; history_len], vec![0.0; history_len]],
            out: [vec![0.0; out_len], vec![0.0; out_len]],
            stages,
            time: 0,
        }
    }

    /// Whether these buffers fit `ir`'s layout.
    pub fn fits(&self, ir: &PreparedIr) -> bool {
        self.stages.len() == ir.stages.len()
            && self.stages.iter().map(|s| s.layout).eq(ir.layouts())
            && !self.history[0].is_empty()
    }

    /// Convolve one stereo input sample with `ir`, which must [`fit`](Self::fits).
    pub fn process(&mut self, input: [f32; 2], ir: &PreparedIr) -> [f32; 2] {
        let t = self.time;
        let h = t % HEAD;
        let history_mask = self.history[0].len() - 1;
        let mut y = [0.0; 2];
        for side in 0..2 {
            let ring = &mut self.head_ring[side];
            ring[h] = input[side];
            ring[h + HEAD] = input[side];
            y[side] = dot(&ring[h + 1..h + 1 + HEAD], &ir.head[side]);
            self.history[side][t & history_mask] = input[side];
        }

        self.time = t.wrapping_add(1);
        if self.time.is_multiple_of(HEAD) {
            let (history, out, time) = (&self.history, &mut self.out, self.time);
            for (stage, stage_ir) in self.stages.iter_mut().zip(&ir.stages) {
                stage.tick(stage_ir, history, out, time);
            }
        }

        let out_mask = self.out[0].len() - 1;
        for (side, y) in y.iter_mut().enumerate() {
            let slot = &mut self.out[side][t & out_mask];
            *y += *slot;
            *slot = 0.0;
        }
        y
    }
}

impl Stage {
    /// Advance by one head tick; `time` counts the samples processed so far
    /// and is a multiple of [`HEAD`].
    fn tick(
        &mut self,
        ir: &StageIr,
        history: &[Vec<f32>; 2],
        out: &mut [Vec<f32>; 2],
        time: usize,
    ) {
        let StageLayout {
            block,
            start,
            partitions,
        } = self.layout;
        let ticks = block / HEAD;
        let tick = (time / HEAD) % ticks;
        let bins = block + 1;
        let size = 2 * block;

        if tick == 0 {
            self.push_block(ir, history, time);
        }

        let first = tick * partitions / ticks;
        let last = (tick + 1) * partitions / ticks;
        for p in first..last {
            if !ir.active[p] {
                continue;
            }
            let slot = (self.newest + partitions - p) % partitions;
            for side in 0..2 {
                let x = &self.fdl[side][slot * bins..(slot + 1) * bins];
                let hs = &ir.spectra[side][p * bins..(p + 1) * bins];
                for ((acc, &x), &hs) in self.acc[side].iter_mut().zip(x).zip(hs) {
                    *acc += x * hs;
                }
            }
        }

        if tick == ticks - 1 {
            let [left, right] = &self.acc;
            for k in 0..bins {
                let (l, r) = (left[k], right[k]);
                self.work[k] = l + Complex::<f32>::i() * r;
                if k > 0 && k < block {
                    self.work[size - k] = l.conj() + Complex::<f32>::i() * r.conj();
                }
            }
            ir.ifft
                .process_with_scratch(&mut self.work, &mut self.scratch);
            // The block just transformed entered at the start of this period,
            // `ticks - 1` ticks ago, and covers the `block` samples before it.
            let entered = time.wrapping_sub((ticks - 1) * HEAD);
            let base = entered.wrapping_sub(block).wrapping_add(start);
            let mask = out[0].len() - 1;
            let scale = 1.0 / size as f32;
            for (i, v) in self.work[block..].iter().enumerate() {
                let at = base.wrapping_add(i) & mask;
                out[0][at] += v.re * scale;
                out[1][at] += v.im * scale;
            }
        }
    }

    /// Transform the last `2 × block` inputs, store the newest block's
    /// spectra in the delay line, and clear the accumulators.
    fn push_block(&mut self, ir: &StageIr, history: &[Vec<f32>; 2], time: usize) {
        let block = self.layout.block;
        let size = 2 * block;
        let bins = block + 1;
        let mask = history[0].len() - 1;
        let from = time.wrapping_sub(size);
        for (i, w) in self.work.iter_mut().enumerate() {
            let at = from.wrapping_add(i) & mask;
            *w = Complex::new(history[0][at], history[1][at]);
        }
        ir.fft
            .process_with_scratch(&mut self.work, &mut self.scratch);

        self.newest = (self.newest + 1) % self.layout.partitions;
        let slot = self.newest * bins;
        let [left, right] = &mut self.fdl;
        for k in 0..bins {
            let a = self.work[k];
            let b = self.work[(size - k) % size].conj();
            left[slot + k] = (a + b) * 0.5;
            right[slot + k] = (a - b) * Complex::new(0.0, -0.5);
        }
        for acc in &mut self.acc {
            acc.fill(Complex::default());
        }
    }
}

#[inline]
fn dot(a: &[f32], b: &[f32; HEAD]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Direct convolution of `x` with `h`.
    fn reference(x: &[f32], h: &[f32]) -> Vec<f32> {
        (0..x.len())
            .map(|n| (0..h.len().min(n + 1)).map(|j| h[j] * x[n - j]).sum())
            .collect()
    }

    fn noise(len: usize, seed: u32) -> Vec<f32> {
        let mut s = seed;
        (0..len)
            .map(|_| {
                s = s.wrapping_mul(1664525).wrapping_add(1013904223);
                (s >> 8) as f32 / (1u32 << 24) as f32 - 0.5
            })
            .collect()
    }

    /// Every stage, and the joins between them, matches direct convolution
    /// with no latency, each side with its own response.
    #[test]
    fn matches_direct_convolution() {
        let ir_len = 12_000;
        let h = [noise(ir_len, 1), noise(ir_len, 2)];
        let ir = PreparedIr::from_taps(&h);
        assert_eq!(ir.stages.len(), 3);
        let mut conv = Convolver::new(&ir);
        assert!(conv.fits(&ir));

        let len = 30_000;
        let x = [noise(len, 3), noise(len, 4)];
        let want = [reference(&x[0], &h[0]), reference(&x[1], &h[1])];
        for n in 0..len {
            let y = conv.process([x[0][n], x[1][n]], &ir);
            for side in 0..2 {
                let err = (y[side] - want[side][n]).abs();
                assert!(
                    err < 2e-3,
                    "side {side} sample {n}: {} vs {}",
                    y[side],
                    want[side][n]
                );
            }
        }
    }

    #[test]
    fn short_response_uses_the_head_alone() {
        let h = [vec![0.5, 0.25], vec![1.0]];
        let ir = PreparedIr::from_taps(&h);
        assert!(ir.stages.is_empty());
        let mut conv = Convolver::new(&ir);
        assert_eq!(conv.process([1.0, 1.0], &ir), [0.5, 1.0]);
        assert_eq!(conv.process([0.0, 0.0], &ir), [0.25, 0.0]);
    }
}
