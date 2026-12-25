use deserr::Deserr;
use modular_dsp_common::utils::sanitize;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use schemars::JsonSchema;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct LagProcessorParams {
    #[input("signal to smooth", type = audio, bounds)]
    input: PolySignal,
    #[input(
        "seconds the output takes to climb 1 V",
        type = control,
        default = 0.01,
        default_doc = "the same as `fall`",
        range = (0.001, ..),
        control_range = (0.001, 10.0),
    )]
    #[deserr(default)]
    rise: Option<PolySignal>,
    #[input(
        "seconds the output takes to drop 1 V",
        type = control,
        default = 0.01,
        range = (0.001, ..),
        control_range = (0.001, 10.0),
    )]
    #[deserr(default)]
    fall: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct LagProcessorOutputs {
    #[output("output", "the smoothed signal", type = cv, bounds = input, default)]
    sample: PolyOutput,
}

#[derive(Default, Clone, Copy, SeedSide)]
struct SlewLaneState {
    current_value: f32,
    initialized: bool,
}

const SLEW_DOCS: ModuleDocs = ModuleDocs {
    summary: "Slew limiter",
    description: "Limits how fast a signal can change, so jumps become glides: \
                  portamento on a pitch, softened steps on stepped modulation, or a \
                  gate rounded into a rise and fall. Rising and falling can glide at \
                  different rates.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[
        DocExample {
            title: "Gliding bassline",
            code: r#"
                tone: $saw($slew($`c2 c3 eb2 g2`, { fall: 0.1 })).lpf(
                  'c5',
                  2,
                )
            "#,
        },
        DocExample {
            title: "Random notes that slide",
            code: r#"
                tone: $sine(
                  $slew(
                    $sah(
                      $noise('white').range('c3', 'c5'),
                      $clock._beatTrigger,
                    ),
                    { fall: 0.05 },
                  ),
                )
            "#,
        },
    ],
};

#[module(name = "$slew", docs = SLEW_DOCS, args(input))]
pub struct LagProcessor {
    outputs: LagProcessorOutputs,
    params: LagProcessorParams,
    lane_state: Box<[SlewLaneState]>,
}

impl LagProcessor {
    pub fn update(&mut self, sample_rate: f32) {
        let num_lanes = self.lane_count();

        for lane in 0..num_lanes {
            let state = &mut self.lane_state[lane];
            let input = self.params.input.get_value(lane);
            // A slewed signal never leaves the span its input swings over.
            if self.outputs.sample.stores_bounds() {
                self.outputs
                    .sample
                    .set_bounds(lane, self.params.input.get_bounds(lane));
            }
            if !state.initialized {
                state.current_value = sanitize(input);
                state.initialized = true;
            }
            // Arrived at the input: the step below would add +0.0, a no-op
            // except that it turns -0.0 into +0.0, so -0.0 still steps.
            if input.to_bits() == state.current_value.to_bits()
                && input.to_bits() != (-0.0f32).to_bits()
            {
                self.outputs.sample.set(lane, state.current_value);
                continue;
            }

            let fall_time = self.params.fall.value_or(lane, 0.01).max(0.001);
            let rise_time = self.params.rise.value_or(lane, fall_time).max(0.001);

            // Calculate max change per sample
            // time is seconds for 1.0v change (full scale)
            // Slew rate = 1.0 / time (V/s)
            // Max delta per sample = Slew rate / sample_rate
            let max_rise = 1.0 / (rise_time * sample_rate);
            let max_fall = 1.0 / (fall_time * sample_rate);

            let diff = input - state.current_value;

            let change = if diff > 0.0 {
                diff.min(max_rise)
            } else {
                diff.max(-max_fall)
            };

            state.current_value += change;
            state.current_value = sanitize(state.current_value);
            self.outputs.sample.set(lane, state.current_value);
        }
    }
}

message_handlers!(impl LagProcessor {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, Signal};

    const SR: f32 = 48_000.0;

    fn make() -> LagProcessor {
        let mut outputs = LagProcessorOutputs::default();
        outputs.set_all_lanes(1);
        LagProcessor {
            params: LagProcessorParams {
                input: PolySignal::mono(Signal::Volts(0.0)),
                rise: Some(PolySignal::mono(Signal::Volts(0.002))),
                fall: None,
            },
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
            lane_state: vec![SlewLaneState::default()].into_boxed_slice(),
        }
    }

    /// One step of the slew limiter toward `input`, rise 0.002 s/V and the
    /// default fall.
    fn reference_step(current: &mut Option<f32>, input: f32) -> f32 {
        let value = current.get_or_insert(sanitize(input));
        let max_rise = 1.0 / (0.002f32.max(0.001) * SR);
        let max_fall = 1.0 / (0.01f32.max(0.001) * SR);
        let diff = input - *value;
        let change = if diff > 0.0 {
            diff.min(max_rise)
        } else {
            diff.max(-max_fall)
        };
        *value = sanitize(*value + change);
        *value
    }

    #[test]
    fn held_inputs_match_the_stepped_limiter_bit_for_bit() {
        let held = [
            (-0.0, 10),
            (5.0, 3000),
            (0.0, 3000),
            (-0.0, 10),
            (2.5, 2000),
        ];
        let mut module = make();
        let mut reference = None;
        for (input, samples) in held {
            module.params.input = PolySignal::mono(Signal::Volts(input));
            for _ in 0..samples {
                module.update(SR);
                let want = reference_step(&mut reference, input);
                assert_eq!(module.outputs.sample.get(0).to_bits(), want.to_bits());
            }
        }
    }
}
