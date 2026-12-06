use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{LaneSum, LaneSumExt, PairSignal, PolyOutput};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

use crate::core::ensemble::{Ensemble, EnsembleRates};

const AMOUNT_DEFAULT: f32 = 2.5;
const DEPTH_DEFAULT: f32 = 2.5;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct ChorusParams {
    #[input(
        "signal to thicken: every lane's left side feeds the left and its right side the right, and a mono lane feeds both",
        type = audio,
    )]
    input: PairSignal,
    #[input(
        "how much chorus joins the dry signal, from none (0) to an even blend (5)",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    amount: Option<LaneSum>,
    #[input(
        "how far the slow and fast swirl sweeps, from a slight shimmer (0) to a deep, wobbling ensemble (5)",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    depth: Option<LaneSum>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ChorusOutputs {
    #[output("output", "the chorused signal, as one stereo lane", type = cv, default)]
    sample: PolyOutput,
}

const CHORUS_DOCS: ModuleDocs = ModuleDocs {
    summary: "Stereo ensemble chorus",
    description: "Mutable Instruments Plaits' ensemble: three delay taps \
                  per side, crossed between the sides and swept by a slow \
                  and a fast LFO, for the lush shimmer of a string \
                  machine. `$mi.stringMachine` plays Plaits' string machine \
                  through it.",
    categories: &[ReferenceCategory::Effect],
    sections: &[],
    examples: &[
        DocExample {
            title: "String machine",
            code: r#"
                const strings = $mi
                  .divideDown('c3:m7', { registration: 1 })
                  .lpf('c6', 1)
                chord: $mi.chorus(strings, { amount: 4 })
            "#,
        },
        DocExample {
            title: "Wide pad",
            code: "keys: $mi.chorus($saw('c3'), { amount: 5, depth: 5 })",
        },
    ],
};

#[module(
    name = "$mi.chorus", stereo = stereo,
    docs = CHORUS_DOCS,
    lanes = 1,
    has_init,
    args(input)
)]
pub struct Chorus {
    outputs: ChorusOutputs,
    state: ChorusState,
    params: ChorusParams,
}

#[derive(Default)]
struct ChorusState {
    sample_rate: f32,
    rates: EnsembleRates,
    ensemble: Ensemble,
    amount: SwapGlide,
    depth: SwapGlide,
    /// The last finite knobs, which a NaN or infinite knob holds.
    held: [f32; 2],
}

fn knob(volts: f32) -> f32 {
    (volts * 0.2).clamp(0.0, 1.0)
}

impl Chorus {
    fn init(&mut self, sample_rate: f32) {
        self.state.sample_rate = sample_rate;
        self.state.rates = EnsembleRates::new(sample_rate);
        self.state.ensemble = Ensemble::new(&self.state.rates);
        self.state.held = [AMOUNT_DEFAULT, DEPTH_DEFAULT];
    }

    fn update(&mut self, _sample_rate: f32) {
        let p = &self.params;
        let [left, right] = p.input.sum_sides();
        let sample_rate = self.state.sample_rate;
        let knobs = [
            self.state.amount.follow(
                p.amount.value_or(AMOUNT_DEFAULT),
                p.amount.glide_mark(),
                sample_rate,
            ),
            self.state.depth.follow(
                p.depth.value_or(DEPTH_DEFAULT),
                p.depth.glide_mark(),
                sample_rate,
            ),
        ];
        let [amount, depth] = hold_knobs(&mut self.state.held, knobs);
        let (left, right) =
            self.state
                .ensemble
                .process(left, right, amount, depth, &self.state.rates);
        self.outputs.sample.set(0, left);
        self.outputs.sample.set(1, right);
    }
}

/// The amount and depth knobs as 0–1, a NaN or infinite knob holding its
/// last finite value in `held`.
fn hold_knobs(held: &mut [f32; 2], knobs: [f32; 2]) -> [f32; 2] {
    for (held, value) in held.iter_mut().zip(knobs) {
        if value.is_finite() {
            *held = value;
        }
    }
    held.map(knob)
}

message_handlers!(impl Chorus {});

#[cfg(test)]
mod tests;
