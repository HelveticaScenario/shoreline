//! The `phaseOffset` control the `$mi.*` oscillators share: a shift of the
//! whole oscillator in time, in cycles. A fresh voice starts at its offset.

pub(crate) use modular_mi_dsp::core::phase_offset::{Follower, Travel};

use crate::core::phase::wrap;
use modular_runtime::types::{GlideMark, SwapGlide};

/// A voice's offset control. A patch edit glides it the short way round the
/// cycle, and a NaN or infinite value holds the last finite one.
#[derive(Clone, Copy, Default)]
pub(crate) struct PhaseOffset {
    glide: SwapGlide,
    /// Whether the voice has started at its offset; a voice carried across a
    /// patch update keeps running from where it is.
    seeded: bool,
}

impl PhaseOffset {
    /// This sample's offset in `[0, 1)`, from the param's value and glide mark.
    #[inline(always)]
    pub(crate) fn update(&mut self, (value, mark): (f32, GlideMark), sample_rate: f32) -> f32 {
        self.glide.update_cyclic(value, mark, sample_rate);
        wrap(*self.glide)
    }

    /// Whether the next [`update`](Self::update) with `mark` glides, so a voice
    /// that skips work on unchanged inputs knows the offset may still move.
    #[inline(always)]
    pub(crate) fn will_glide(&self, mark: GlideMark) -> bool {
        self.glide.will_glide(mark)
    }

    /// True once, the first time a voice asks: a fresh voice seeds its phases
    /// at the offset.
    #[inline(always)]
    pub(crate) fn seed(&mut self) -> bool {
        !std::mem::replace(&mut self.seeded, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::poly::PolySignal;
    use modular_runtime::types::Signal;

    fn mark() -> GlideMark {
        PolySignal::mono(Signal::Volts(0.0)).glide_mark(0)
    }

    #[test]
    fn offset_wraps_holds_and_seeds_once() {
        let mut offset = PhaseOffset::default();
        assert!((offset.update((1.25, mark()), 48000.0) - 0.25).abs() < 1e-6);
        assert!((offset.update((f32::NAN, mark()), 48000.0) - 0.25).abs() < 1e-6);
        assert!((offset.update((f32::NEG_INFINITY, mark()), 48000.0) - 0.25).abs() < 1e-6);
        assert!(offset.seed());
        assert!(!offset.seed());
    }

    #[test]
    fn unpatched_offset_is_zero() {
        let mut offset = PhaseOffset::default();
        assert_eq!(offset.update((0.0, mark()), 48000.0).to_bits(), 0);
        assert_eq!(offset.update((f32::NAN, mark()), 48000.0).to_bits(), 0);
    }
}
