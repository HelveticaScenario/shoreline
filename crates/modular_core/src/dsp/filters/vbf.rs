//! Variable-bandwidth bandpass filter with a saturating resonance loop.
//!
//! A one-pole highpass into a one-pole lowpass, their corners spread either
//! side of the centre, with the output fed back to the input through a
//! soft limiter. Both poles are zero-delay (trapezoidal) integrators, and the
//! loop is solved within the sample, so resonance never detunes the centre.

use deserr::Deserr;
use schemars::JsonSchema;

use crate::dsp::utils::saturation::tanh_and_slope;
use crate::dsp::utils::{SchmittTrigger, sanitize, voct_to_hz};
use crate::module_docs::{DocExample, ModuleDocs};
use crate::poly::{PolyOutput, PolySignal, PolySignalExt};
use crate::reference_category::ReferenceCategory;
use crate::types::SwapGlide;

/// Level the loop limiter flattens towards, in volts.
const LIMIT: f32 = 8.0;
/// Feedback gain at full resonance. The loop oscillates once feedback
/// outweighs the filter's centre loss, which only a wide filter allows.
const MAX_FEEDBACK: f32 = 1.15;
/// The loop's instantaneous gain stays below this, so it has one solution.
const MAX_LOOP_GAIN: f32 = 0.98;
/// Highest centre, as a fraction of the sample rate.
const MAX_CENTRE: f32 = 0.45;
/// Newton steps solving the limiter in the loop each sample.
const NEWTON_STEPS: usize = 2;
/// A ping is a 10 V pulse decaying with this time constant.
const PING_VOLTS: f32 = 10.0;
const PING_SECONDS: f32 = 1e-4;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct VbfParams {
    #[input("the sound to filter", type = audio)]
    input: PolySignal,
    #[input(
        "centre of the band, where it rings",
        type = frequency,
        range = (-3.57, 6.39),
    )]
    freq: PolySignal,
    #[input(
        "how far the band reaches either side of the centre, in octaves",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    width: Option<PolySignal>,
    #[input(
        "feedback that makes the centre ring; past about 4.5 a wide band sings on its own",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    resonance: Option<PolySignal>,
    #[input("each rising edge strikes the filter", type = trig)]
    #[deserr(default)]
    ping: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct VbfOutputs {
    #[output("output", "the band", type = cv, default)]
    sample: PolyOutput,
}

#[derive(Default, Clone, Copy, SeedSide)]
struct LaneState {
    /// Trapezoidal integrator states of the highpass and lowpass poles.
    highpass: f32,
    lowpass: f32,
    /// Last sample's loop node, the Newton solve's starting guess.
    node: f32,
    /// What is left of the last ping's pulse.
    ping_level: f32,
    ping_trigger: SchmittTrigger,
    freq: SwapGlide,
    width: SwapGlide,
    resonance: SwapGlide,
}

#[derive(Default)]
struct VbfState {
    /// Per-sample decay of a ping's pulse.
    ping_decay: f32,
}

const VBF_DOCS: ModuleDocs = ModuleDocs {
    summary: "Variable-bandwidth bandpass filter",
    description: "A bandpass whose width spreads from a narrow peak to the whole audio \
                  range, with resonance that rings and, once the band is wide, sings as \
                  a sine oscillator tracking `freq`. Narrow bands lose level and \
                  resonance. A trigger at `ping` strikes it for kicks, toms and bells.",
    categories: &[ReferenceCategory::Filter],
    sections: &[],
    examples: &[
        DocExample {
            title: "Pinged kick",
            code: "kick: $vbf(0, 'c1', 2.5, 4.4, { ping: $clock._beatTrigger })",
        },
        DocExample {
            title: "Swept band on a saw",
            code: r#"
                lead: $saw('c3').vbf(
                  $sine('0.1hz').range('c3', 'c6'),
                  $sine('0.07hz').range(0, 3),
                  3,
                )
            "#,
        },
    ],
};

#[module(
    name = "$vbf",
    docs = VBF_DOCS,
    args(input, freq, width, resonance),
    has_init,
    experimental
)]
pub struct Vbf {
    outputs: VbfOutputs,
    state: VbfState,
    lane_state: Box<[LaneState]>,
    params: VbfParams,
}

/// Coefficients for one sample, from the glided params.
#[derive(Clone, Copy)]
struct Coeffs {
    /// One-pole gains `g / (1 + g)` of the highpass and lowpass corners.
    highpass: f32,
    lowpass: f32,
    feedback: f32,
}

impl Coeffs {
    fn new(freq: f32, width: f32, resonance: f32, sample_rate: f32) -> Self {
        let centre = voct_to_hz(freq.clamp(-3.57, 6.39)).min(MAX_CENTRE * sample_rate);
        // Spread in the warped domain, so the corners' geometric mean, where
        // the poles' phases cancel, lands exactly on the centre.
        let warped = (std::f32::consts::PI * centre / sample_rate).tan();
        let spread = width.clamp(0.0, 5.0).exp2();
        let gain = |g: f32| g / (1.0 + g);
        let (highpass, lowpass) = (gain(warped / spread), gain(warped * spread));
        let feedback = resonance.clamp(0.0, 5.0) / 5.0 * MAX_FEEDBACK;
        let instant = lowpass * (1.0 - highpass);
        Self {
            highpass,
            lowpass,
            feedback: feedback.min(MAX_LOOP_GAIN / instant),
        }
    }
}

impl LaneState {
    /// Filters one sample of `input` (ping included).
    #[inline]
    fn step(&mut self, input: f32, c: Coeffs) -> f32 {
        // Each pole's output is affine in its input, so the band output is
        // `instant · node + rest` for the node `input + feedback · band`.
        let instant = c.lowpass * (1.0 - c.highpass);
        let rest = (1.0 - c.lowpass) * self.lowpass - instant * self.highpass;
        let drive = input + c.feedback * rest;
        let loop_gain = c.feedback * instant;
        // Solve `node = LIMIT · tanh((drive + loop_gain · node) / LIMIT)`;
        // `loop_gain` below 1 makes the root unique.
        let mut node = self.node;
        for _ in 0..NEWTON_STEPS {
            let (t, slope) = tanh_and_slope((drive + loop_gain * node) / LIMIT);
            node -= (node - LIMIT * t) / (1.0 - loop_gain * slope);
        }
        let node = sanitize(node);
        self.node = node;

        let low = c.highpass * node + (1.0 - c.highpass) * self.highpass;
        self.highpass = 2.0 * low - self.highpass;
        let high = node - low;
        let band = c.lowpass * high + (1.0 - c.lowpass) * self.lowpass;
        self.lowpass = 2.0 * band - self.lowpass;
        band
    }
}

impl Vbf {
    /// Sample-rate-only, so the swap of `state` on a patch update keeps it
    /// correct.
    fn init(&mut self, sample_rate: f32) {
        self.state.ping_decay = (-1.0 / (PING_SECONDS * sample_rate)).exp();
    }

    fn update(&mut self, sample_rate: f32) {
        let p = &self.params;
        let ping_decay = self.state.ping_decay;
        for (lane, state) in self.lane_state.iter_mut().enumerate() {
            let freq =
                state
                    .freq
                    .follow(p.freq.get_value(lane), p.freq.glide_mark(lane), sample_rate);
            let width = state.width.follow(
                p.width.value_or(lane, VbfParams::WIDTH_DEFAULT),
                p.width.glide_mark(lane),
                sample_rate,
            );
            let resonance = state.resonance.follow(
                p.resonance.value_or(lane, VbfParams::RESONANCE_DEFAULT),
                p.resonance.glide_mark(lane),
                sample_rate,
            );
            if let Some(ping) = &p.ping
                && state
                    .ping_trigger
                    .process_with_edge(ping.get_value(lane))
                    .1
                    .is_rising()
            {
                state.ping_level += PING_VOLTS;
            }
            let input = p.input.get_value(lane) + state.ping_level;
            state.ping_level *= ping_decay;
            let coeffs = Coeffs::new(freq, width, resonance, sample_rate);
            self.outputs.sample.set(lane, state.step(input, coeffs));
        }
    }
}

message_handlers!(impl Vbf {});

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    const RATE: f32 = 48_000.0;

    /// The filter's response to `input` at fixed settings.
    fn run(
        freq_hz: f32,
        width: f32,
        resonance: f32,
        input: impl Fn(usize) -> f32,
        n: usize,
    ) -> Vec<f32> {
        let freq = (freq_hz / 261.625_58).log2();
        let coeffs = Coeffs::new(freq, width, resonance, RATE);
        let mut lane = LaneState::default();
        (0..n).map(|i| lane.step(input(i), coeffs)).collect()
    }

    fn peak(samples: &[f32]) -> f32 {
        samples.iter().fold(0.0, |peak, s| peak.max(s.abs()))
    }

    fn tone(freq_hz: f32) -> impl Fn(usize) -> f32 {
        move |i| (TAU * freq_hz * i as f32 / RATE).sin()
    }

    #[test]
    fn centre_gain_rises_from_minus_6_db_to_unity_with_width() {
        let gain_db =
            |width| 20.0 * peak(&run(700.0, width, 0.0, tone(700.0), 24_000)[19_200..]).log10();
        assert!((gain_db(0.0) + 6.02).abs() < 0.1, "{}", gain_db(0.0));
        assert!(gain_db(5.0).abs() < 0.1, "{}", gain_db(5.0));
    }

    #[test]
    fn rejects_far_from_a_narrow_centre() {
        let far = peak(&run(1_000.0, 0.0, 0.0, tone(8_000.0), 24_000)[19_200..]);
        assert!(far < 0.15, "{far}");
    }

    /// Frequency of `samples` from its upward zero crossings.
    fn pitch(samples: &[f32]) -> f32 {
        let crossings: Vec<f32> = samples
            .windows(2)
            .enumerate()
            .filter(|(_, w)| w[0] < 0.0 && w[1] >= 0.0)
            .map(|(i, w)| i as f32 + w[0] / (w[0] - w[1]))
            .collect();
        let span = crossings.last().unwrap() - crossings[0];
        RATE * (crossings.len() - 1) as f32 / span
    }

    #[test]
    fn a_wide_resonant_band_sings_at_its_centre() {
        for centre in [110.0, 440.0, 1_760.0] {
            let out = run(
                centre,
                2.0,
                5.0,
                |i| if i == 0 { 0.01 } else { 0.0 },
                96_000,
            );
            let tail = &out[48_000..];
            assert!(peak(tail) > 1.0, "{centre} Hz rings out: {}", peak(tail));
            let cents = 1200.0 * (pitch(tail) / centre).log2();
            assert!(cents.abs() < 20.0, "{centre} Hz sings {cents} cents off");
        }
    }

    #[test]
    fn a_narrow_band_never_sings() {
        let out = run(440.0, 1.0, 5.0, |i| if i == 0 { 1.0 } else { 0.0 }, 48_000);
        assert!(peak(&out[24_000..]) < 1e-3);
    }

    #[test]
    fn a_ping_rings_and_dies_away() {
        let decay = (-1.0 / (PING_SECONDS * RATE)).exp();
        let out = run(
            100.0,
            2.5,
            4.2,
            |i| PING_VOLTS * decay.powi(i as i32),
            48_000,
        );
        assert!(peak(&out[..4_800]) > 1.0, "{}", peak(&out[..4_800]));
        assert!(peak(&out[36_000..]) < 1e-3, "{}", peak(&out[36_000..]));
    }
}
