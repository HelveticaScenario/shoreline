//! The `blend` output of a module with Plaits' main and aux outputs: the two
//! crossfaded by `mix`, 0 V the main alone and 5 V the aux alone.

use modular_runtime::types::{GlideMark, SwapGlide};

/// One lane's crossfade, gliding `mix` across patch updates.
#[derive(Clone, Copy, Default, SeedSide)]
pub(crate) struct Blend {
    mix: SwapGlide,
}

impl Blend {
    /// `main` crossfaded into `aux` by `mix` volts. Exactly `main` at 0 V and
    /// exactly `aux` at 5 V; a NaN `mix` holds the last finite one.
    #[inline(always)]
    pub(crate) fn step(
        &mut self,
        main: f32,
        aux: f32,
        (mix, mark): (f32, GlideMark),
        sample_rate: f32,
    ) -> f32 {
        self.mix.update(mix.clamp(0.0, 5.0), mark, sample_rate);
        let t = *self.mix * 0.2;
        main * (1.0 - t) + aux * t
    }
}

#[cfg(test)]
mod tests {
    use super::Blend;
    use modular_runtime::poly::PolySignal;
    use modular_runtime::types::Signal;

    fn mark() -> modular_runtime::types::GlideMark {
        PolySignal::mono(Signal::Volts(0.0)).glide_mark(0)
    }

    #[test]
    fn ends_pass_one_output_through() {
        let mut blend = Blend::default();
        assert_eq!(blend.step(0.3, -0.7, (0.0, mark()), 48000.0), 0.3);
        assert_eq!(blend.step(0.3, -0.7, (5.0, mark()), 48000.0), -0.7);
        assert_eq!(blend.step(0.3, -0.7, (9.0, mark()), 48000.0), -0.7);
        assert_eq!(blend.step(0.3, -0.7, (-2.0, mark()), 48000.0), 0.3);
    }

    #[test]
    fn nan_mix_holds_the_last_finite_one() {
        let mut blend = Blend::default();
        assert_eq!(blend.step(0.3, -0.7, (f32::NAN, mark()), 48000.0), 0.3);
        assert_eq!(blend.step(0.3, -0.7, (5.0, mark()), 48000.0), -0.7);
        assert_eq!(blend.step(0.3, -0.7, (f32::NAN, mark()), 48000.0), -0.7);
    }

    #[test]
    fn midpoint_averages() {
        let mut blend = Blend::default();
        assert!((blend.step(1.0, -1.0, (2.5, mark()), 48000.0)).abs() < 1e-6);
    }
}
