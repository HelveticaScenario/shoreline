use crate::{
    consts::{LUT_SINE, LUT_SINE_SIZE},
    utils::{interpolate, wrap},
};
use deserr::Deserr;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;
use schemars::JsonSchema;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
#[deserr(deny_unknown_fields)]
struct PSineOscillatorParams {
    #[input(
        "phase to read the wave at, usually from `$ramp`: the range is one cycle; values outside wrap",
        type = audio,
        range = (0.0, 1.0),
    )]
    phase: PolySignal,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PSineOscillatorOutputs {
    #[output("output", "the sine wave", type = cv, default, range = (-5.0, 5.0))]
    sample: PolyOutput,
}

const P_SINE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Phase-driven sine",
    description: "A sine that follows a phase input instead of running at its \
                  own pitch. Drive it from `$ramp` through `$pWarp` to bend the \
                  cycle into new timbres, or share one ramp between phase \
                  oscillators to keep them locked together.",
    categories: &[ReferenceCategory::Oscillator, ReferenceCategory::Phase],
    sections: &[],
    examples: &[DocExample {
        title: "Bending sine",
        code: r#"
            tone: $pSine(
              $pWarp(
                $ramp('c3'),
                $phase.bend($sine('0.2hz').range(-3, 3)),
              ),
            )
        "#,
    }],
};

#[module(name = "$pSine", docs = P_SINE_DOCS, args(phase))]
pub struct PSineOscillator {
    outputs: PSineOscillatorOutputs,
    params: PSineOscillatorParams,
}

impl PSineOscillator {
    fn update(&mut self, _sample_rate: f32) {
        let num_lanes = self.lane_count();

        for lane in 0..num_lanes {
            let phase = wrap(0.0..1.0, self.params.phase.get_value(lane));
            let sine = interpolate(LUT_SINE, phase, LUT_SINE_SIZE);
            self.outputs.sample.set(lane, sine * 5.0);
        }
    }
}

message_handlers!(impl PSineOscillator {});
