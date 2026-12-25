use deserr::Deserr;
use schemars::JsonSchema;

use std::ops::Range;

use modular_dsp_common::utils::{hz_to_voct, voct_to_hz};
use modular_runtime::block_input::{self, InputScratch};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

/// Lower bound for the post-scale frequency, keeping `hz_to_voct` away from log2(≤0).
const MIN_HZ: f32 = 1e-4;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct MulHzParams {
    #[input("pitch to scale", type = pitch)]
    input: PolySignal,
    #[input(
        "frequency ratio: 1 unchanged, 2 an octave up, 0.5 an octave down, 1.5 a just fifth up",
        type = control,
        default = 1.0,
        range = (0.0, ..),
        control_range = (0.0, 4.0),
    )]
    factor: PolySignal,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct MulHzOutputs {
    #[output("output", "the scaled pitch", type = cv, default)]
    sample: PolyOutput,
}

const MUL_HZ_DOCS: ModuleDocs = ModuleDocs {
    summary: "Multiply a pitch's frequency",
    description: "Multiplies a pitch's frequency by a ratio, for pure just intervals \
                  and harmonics that equal-tempered transposition misses. A ratio of \
                  1.5 is a beatless fifth.",
    categories: &[ReferenceCategory::Pitch],
    sections: &[],
    examples: &[DocExample {
        title: "Just-tuned fifths",
        code: r#"
            const root = $`c3 a2 f2 g2`
            melody: $saw(root)
            melody2: $saw($mulHz(root, 1.5))
        "#,
    }],
};

#[module(name = "$mulHz", docs = MUL_HZ_DOCS, args(input, factor), block)]
pub struct MulHz {
    outputs: MulHzOutputs,
    params: MulHzParams,
    lane_state: Box<[SwapGlide]>,
}

/// The V/Oct pitch `voct` with its frequency multiplied by `factor`.
#[inline(always)]
fn mul_hz(voct: f32, factor: f32) -> f32 {
    hz_to_voct((voct_to_hz(voct) * factor).max(MIN_HZ))
}

impl MulHz {
    fn update(&mut self, sample_rate: f32) {
        let factor = &self.params.factor;
        for i in 0..self.lane_count() {
            let factor_value =
                self.lane_state[i].follow(factor.get_value(i), factor.glide_mark(i), sample_rate);
            let value = mul_hz(self.params.input.get_value(i), factor_value);
            self.outputs.sample.set(i, value);
        }
    }

    fn process_block(
        &mut self,
        outputs: &mut MulHzBlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        let glides = &mut self.lane_state[..lanes];
        let factor = &self.params.factor;
        if factor.glides_pending(glides) {
            return None;
        }
        let (mut s0, mut s1) = (InputScratch::new(), InputScratch::new());
        let input = self
            .params
            .input
            .block_input(range.clone(), lanes, &mut s0)?;
        let factor_input = factor.block_input(range.clone(), lanes, &mut s1)?;
        factor.settle_glides(glides, factor_input.row(range.end - 1));
        block_input::map(
            &mut outputs.sample,
            range,
            [input, factor_input],
            |[x, factor]| mul_hz(x, factor),
        );
        Some(())
    }
}

message_handlers!(impl MulHz {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, Signal};

    fn make(input_voct: f32, factor: f32) -> MulHz {
        let mut outputs = MulHzOutputs::default();
        outputs.set_all_lanes(1);
        MulHz {
            params: MulHzParams {
                input: PolySignal::mono(Signal::Volts(input_voct)),
                factor: PolySignal::mono(Signal::Volts(factor)),
            },
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
            lane_state: Box::new([SwapGlide::default()]),
        }
    }

    #[test]
    fn multiplies_frequency() {
        // Unity factor leaves the pitch unchanged.
        let mut m = make(0.0, 1.0);
        m.update(48000.0);
        assert!(m.outputs.sample.get(0).abs() < 1e-5);

        // Factor 2 = up one octave (+1 V).
        let mut m = make(0.0, 2.0);
        m.update(48000.0);
        assert!((m.outputs.sample.get(0) - 1.0).abs() < 1e-5);

        // Factor 0.5 = down one octave (-1 V).
        let mut m = make(0.0, 0.5);
        m.update(48000.0);
        assert!((m.outputs.sample.get(0) + 1.0).abs() < 1e-5);
    }

    #[test]
    fn floors_non_positive_frequency() {
        // Factor 0 drives frequency to 0; output must stay finite.
        let mut m = make(0.0, 0.0);
        m.update(48000.0);
        assert!(m.outputs.sample.get(0).is_finite());
    }
}
