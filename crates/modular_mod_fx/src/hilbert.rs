//! Broadband 90° phase splitter (Hilbert transformer).
//!
//! Two parallel chains of second-order allpass sections whose phase responses
//! differ by 90° across nearly the whole spectrum, after Olli Niemitalo's
//! eight-section design. The coefficients are fixed in normalised frequency,
//! so the band edges scale with the sample rate: about 25 Hz to 23.9 kHz at
//! 48 kHz, within 0.7°.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::sanitize;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

const SECTIONS: usize = 4;

/// Squared allpass coefficients of the chain feeding `imag`, which also runs
/// one sample late.
const IMAG_COEFFS: [f32; SECTIONS] = squares([
    0.692_387_8,
    0.936_065_432_295_9,
    0.988_229_522_686,
    0.998_748_845_273_7,
]);

/// Squared allpass coefficients of the chain feeding `real`.
const REAL_COEFFS: [f32; SECTIONS] = squares([
    0.402_192_116_242_6,
    0.856_171_088_242,
    0.972_290_954_565_1,
    0.995_288_479_127_8,
]);

const fn squares(a: [f64; SECTIONS]) -> [f32; SECTIONS] {
    let mut out = [0.0; SECTIONS];
    let mut i = 0;
    while i < SECTIONS {
        out[i] = (a[i] * a[i]) as f32;
        i += 1;
    }
    out
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct HilbertParams {
    #[input("the sound to split", type = audio)]
    input: PolySignal,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct HilbertOutputs {
    #[output("real", "the input with every frequency's phase turned", type = cv, default)]
    real: PolyOutput,
    #[output(
        "imag",
        "the input turned a further 90° behind `real` at every frequency",
        type = cv
    )]
    imag: PolyOutput,
}

/// One chain of allpass sections in `z⁻²`: `y[n] = a²·(x[n] + y[n−2]) − x[n−2]`.
#[derive(Default, Clone, Copy)]
struct Chain {
    /// Each section's last two inputs and outputs, newest first.
    x: [[f32; 2]; SECTIONS],
    y: [[f32; 2]; SECTIONS],
}

impl Chain {
    #[inline(always)]
    fn process(&mut self, input: f32, coeffs: &[f32; SECTIONS]) -> f32 {
        let mut signal = input;
        for ((x, y), &a2) in self.x.iter_mut().zip(&mut self.y).zip(coeffs) {
            let out = sanitize(a2 * (signal + y[1]) - x[1]);
            *x = [signal, x[0]];
            *y = [out, y[0]];
            signal = out;
        }
        signal
    }
}

#[derive(Default, Clone, Copy, SeedSide)]
struct LaneState {
    real: Chain,
    imag: Chain,
    /// The imaginary chain's previous output, read one sample late.
    imag_delay: f32,
}

const HILBERT_DOCS: ModuleDocs = ModuleDocs {
    summary: "90° phase splitter",
    description: "Splits a sound into two copies a quarter cycle apart at every \
                  frequency, keeping its timbre and level. Multiply them by a sine and \
                  cosine pair and add or subtract for a frequency shifter, or feed them \
                  to `$polar` for the sound's envelope. Content below about 25 Hz loses \
                  the 90° split, or below 50 Hz at a 96 kHz sample rate.",
    categories: &[ReferenceCategory::Filter, ReferenceCategory::Effect],
    sections: &[],
    examples: &[DocExample {
        title: "Frequency shifter",
        code: r#"
            const shift = $sine('30hz')
            const h = $hilbert($saw($`c3 eb3 g3 bb3`))
            lead: $sub($mul(h, shift._cos), $mul(h._imag, shift)).div(5)
        "#,
    }],
};

#[module(name = "$hilbert", docs = HILBERT_DOCS, args(input), experimental)]
pub struct Hilbert {
    outputs: HilbertOutputs,
    lane_state: Box<[LaneState]>,
    params: HilbertParams,
}

impl LaneState {
    #[inline(always)]
    fn step(&mut self, input: f32) -> (f32, f32) {
        let imag = self.imag_delay;
        self.imag_delay = self.imag.process(input, &IMAG_COEFFS);
        let real = self.real.process(input, &REAL_COEFFS);
        (real, imag)
    }
}

impl Hilbert {
    fn update(&mut self, _sample_rate: f32) {
        for (lane, state) in self.lane_state.iter_mut().enumerate() {
            let (real, imag) = state.step(self.params.input.get_value(lane));
            self.outputs.real.set(lane, real);
            self.outputs.imag.set(lane, imag);
        }
    }
}

message_handlers!(impl Hilbert {});

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    /// `real` and `imag` for a 5 V cosine at `freq` Hz, after the chains
    /// settle.
    fn split(freq: f32) -> (Vec<f32>, Vec<f32>) {
        let mut lane = LaneState::default();
        (0..96_000)
            .map(|n| lane.step(5.0 * (TAU * freq * n as f32 / 48_000.0).cos()))
            .skip(72_000)
            .unzip()
    }

    #[test]
    fn imag_trails_real_by_a_quarter_cycle_across_the_band() {
        for freq in [40.0, 200.0, 1_000.0, 5_000.0, 15_000.0] {
            let (real, imag) = split(freq);
            // Equal level and a 90° lag make (real, imag) trace a circle of
            // radius 5, turning anticlockwise.
            for (n, (&re, &im)) in real.iter().zip(&imag).enumerate() {
                let radius = re.hypot(im);
                assert!((radius - 5.0).abs() < 0.1, "{freq} Hz, {n}: {radius}");
            }
            let turn = real
                .windows(2)
                .zip(imag.windows(2))
                .map(|(re, im)| re[0] * im[1] - im[0] * re[1])
                .sum::<f32>();
            assert!(turn > 0.0, "{freq} Hz: imag must trail real");
        }
    }

    #[test]
    fn recovers_after_input_that_overflows_the_chains() {
        for bad in [f32::NAN, f32::INFINITY, f32::MAX] {
            let mut lane = LaneState::default();
            for _ in 0..20 {
                lane.step(bad);
            }
            // The slowest section takes about two seconds to ring out.
            let tail: Vec<(f32, f32)> = (0..192_000)
                .map(|n| lane.step(5.0 * (TAU * 1_000.0 * n as f32 / 48_000.0).cos()))
                .skip(191_000)
                .collect();
            for (re, im) in tail {
                let radius = re.hypot(im);
                assert!((radius - 5.0).abs() < 0.1, "{bad}: {radius}");
            }
        }
    }
}
