//! FFT plans shared by every effect that transforms audio, built once per
//! size. The cache keeps every plan forever, so dropping a module on the
//! audio thread never frees one.

use std::sync::{Arc, Mutex};

use rustfft::{Fft, FftPlanner};

/// Forward and inverse plans for one transform size.
#[derive(Clone)]
pub(crate) struct FftPair {
    pub(crate) forward: Arc<dyn Fft<f32>>,
    pub(crate) inverse: Arc<dyn Fft<f32>>,
}

impl FftPair {
    /// Scratch that runs either direction in place.
    pub(crate) fn scratch_len(&self) -> usize {
        self.forward
            .get_inplace_scratch_len()
            .max(self.inverse.get_inplace_scratch_len())
    }
}

/// The plans for `size`. Main thread only: it locks and may allocate.
pub(crate) fn fft_pair(size: usize) -> FftPair {
    static CACHE: Mutex<Vec<(usize, FftPair)>> = Mutex::new(Vec::new());
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, pair)) = cache.iter().find(|(cached, _)| *cached == size) {
        return pair.clone();
    }
    let mut planner = FftPlanner::<f32>::new();
    let pair = FftPair {
        forward: planner.plan_fft_forward(size),
        inverse: planner.plan_fft_inverse(size),
    };
    cache.push((size, pair.clone()));
    pair
}
