//! Three-band crossover / band splitter module.
//!
//! Splits input into low, mid, and high frequency bands using
//! Linkwitz-Riley 4th-order crossover filters.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::{changed, sanitize};
use modular_filters_fx_dsp::response::{Response, cutoff_gain};
use modular_filters_fx_dsp::svf_core::{self, SvfCoeffs};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{
    poly::{PolyOutput, PolySignal, PolySignalExt},
    types::{GlideMark, SwapGlide},
};

const BUTTERWORTH_Q: f32 = std::f32::consts::FRAC_1_SQRT_2;

// ── Params & Outputs ─────────────────────────────────────────────────────────

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct CrossoverParams {
    #[input("the sound to split", type = audio)]
    input: PolySignal,
    #[input(
        "where the low band ends and the mid band begins",
        type = frequency,
        // 200 Hz
        default = -0.389,
        range = (-3.71, ..),
    )]
    #[deserr(default)]
    low_mid_freq: Option<PolySignal>,
    #[input(
        "where the mid band ends and the high band begins",
        type = frequency,
        // 2 kHz
        default = 2.935,
        range = (-3.71, ..),
    )]
    #[deserr(default)]
    mid_high_freq: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct CrossoverOutputs {
    #[output("thru", "input passed through unchanged", type = cv, default)]
    sample: PolyOutput,
    #[output("low", "frequencies below lowMidFreq", type = cv)]
    low: PolyOutput,
    #[output("mid", "frequencies between lowMidFreq and midHighFreq", type = cv)]
    mid: PolyOutput,
    #[output("high", "frequencies above midHighFreq", type = cv)]
    high: PolyOutput,
}

// ── Filter sections ──────────────────────────────────────────────────────────

/// Butterworth (Q = 1/√2) lowpass and highpass at one crossover point.
fn compute_coeffs(voct: f32, sample_rate: f32) -> (SvfCoeffs, SvfCoeffs) {
    let g = cutoff_gain(voct, sample_rate);
    let k = 1.0 / BUTTERWORTH_Q;
    (
        Response::Lowpass.coeffs(g, k),
        Response::Highpass.coeffs(g, k),
    )
}

/// One Linkwitz-Riley 4th-order leg: two identical Butterworth sections in series.
#[derive(Clone, Copy, Default)]
struct Lr4State {
    ic: [[f32; 2]; 2],
}

impl Lr4State {
    #[inline]
    fn process(&mut self, input: f32, coeffs: &SvfCoeffs) -> f32 {
        let [[a1, a2], [b1, b2]] = &mut self.ic;
        let mid = svf_core::process(coeffs, a1, a2, input);
        svf_core::process(coeffs, b1, b2, mid)
    }
}

/// Glided crossover frequency and the coefficients derived from it.
/// `NaN` = never computed.
#[derive(Clone, Copy)]
struct CrossoverPoint {
    glide: SwapGlide,
    last: f32,
    lp: SvfCoeffs,
    hp: SvfCoeffs,
}

impl Default for CrossoverPoint {
    fn default() -> Self {
        Self {
            glide: SwapGlide::default(),
            last: f32::NAN,
            lp: SvfCoeffs::default(),
            hp: SvfCoeffs::default(),
        }
    }
}

impl CrossoverPoint {
    #[inline]
    fn refresh(&mut self, voct: f32, mark: GlideMark, sample_rate: f32) {
        self.glide.update(voct, mark, sample_rate);
        let v = *self.glide;
        if changed(v, self.last) {
            (self.lp, self.hp) = compute_coeffs(v, sample_rate);
            self.last = v;
        }
    }
}

// ── Per-lane state ────────────────────────────────────────────────────────

#[derive(Clone, Copy, Default, SeedSide)]
struct LaneState {
    /// LOW band: LR4 lowpass at the low/mid point.
    low_lp: Lr4State,
    /// MID band: LR4 highpass at the low/mid point, then LR4 lowpass at the
    /// mid/high point.
    mid_hp: Lr4State,
    mid_lp: Lr4State,
    /// HIGH band: LR4 highpass at the mid/high point.
    high_hp: Lr4State,
    low_mid: CrossoverPoint,
    mid_high: CrossoverPoint,
}

// ── Module ───────────────────────────────────────────────────────────────────

const XOVER_DOCS: ModuleDocs = ModuleDocs {
    summary: "Three-band crossover",
    description: "Splits a sound into low, mid and high bands at two crossover points, so each \
                  band can be processed on its own and mixed back together. Its `thru` output \
                  passes the sound through unchanged; tap `._low`, `._mid` and `._high` for the bands.",
    categories: &[ReferenceCategory::Filter],
    sections: &[],
    examples: &[DocExample {
        title: "Tremolo on the mids only",
        code: r#"
            const bands = $xover($saw('c2'))
            bass: $mix([
              bands._low,
              bands._mid.amp($sine('4hz').range(0, 5)),
              bands._high,
            ])
        "#,
    }],
};

#[module(name = "$xover", docs = XOVER_DOCS, args(input), experimental)]
pub struct Crossover {
    outputs: CrossoverOutputs,
    lane_state: Box<[LaneState]>,
    params: CrossoverParams,
}

impl Crossover {
    fn update(&mut self, sample_rate: f32) {
        let lanes = self.lane_count();

        for lane in 0..lanes {
            let state = &mut self.lane_state[lane];

            let input = self.params.input.get_value(lane);

            // ── Read crossover frequencies ───────────────────────────────
            let low_mid_voct = self
                .params
                .low_mid_freq
                .value_or(lane, CrossoverParams::LOW_MID_FREQ_DEFAULT);
            let mid_high_voct = self
                .params
                .mid_high_freq
                .value_or(lane, CrossoverParams::MID_HIGH_FREQ_DEFAULT);

            state.low_mid.refresh(
                low_mid_voct,
                self.params.low_mid_freq.glide_mark(lane),
                sample_rate,
            );
            state.mid_high.refresh(
                mid_high_voct,
                self.params.mid_high_freq.glide_mark(lane),
                sample_rate,
            );

            // ── Split into 3 bands using LR4 crossover ──────────────────
            let x = sanitize(input);
            // Low band: input → LPF₁ → LPF₂ (at low_mid_freq)
            let low_band = state.low_lp.process(x, &state.low_mid.lp);

            // Mid band: input → HPF₁ → HPF₂ (at low_mid_freq) → LPF₁ → LPF₂ (at mid_high_freq)
            let mid_hp_out = state.mid_hp.process(x, &state.low_mid.hp);
            let mid_band = state.mid_lp.process(mid_hp_out, &state.mid_high.lp);

            // High band: input → HPF₁ → HPF₂ (at mid_high_freq)
            let high_band = state.high_hp.process(x, &state.mid_high.hp);

            // ── Write outputs ───────────────────────────────────────────
            self.outputs.sample.set(lane, input);
            self.outputs.low.set(lane, low_band);
            self.outputs.mid.set(lane, mid_band);
            self.outputs.high.set(lane, high_band);
        }
    }
}

message_handlers!(impl Crossover {});
