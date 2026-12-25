use deserr::Deserr;
use modular_dsp_common::utils::wrap;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{
    poly::{PolyOutput, PolySignal, PolySignalExt},
    types::SwapGlide,
};
use schemars::JsonSchema;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
#[deserr(deny_unknown_fields)]
struct PPulseOscillatorParams {
    #[input(
        "phase to read the wave at, usually from `$ramp`: the range is one cycle; values outside wrap",
        type = audio,
        range = (0.0, 1.0),
    )]
    phase: PolySignal,
    #[input(
        "pulse width: 0 a thin high spike, 2.5 square, 5 a thin low notch",
        type = control,
        default = 2.5,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    width: Option<PolySignal>,
    #[input(
        "pulse width modulation, added to `width`",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
    )]
    #[deserr(default)]
    pwm: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PPulseOscillatorOutputs {
    #[output("output", "the pulse wave", type = cv, default, range = (-5.0, 5.0))]
    sample: PolyOutput,
}

/// Per-lane state for width glide and phase tracking
#[derive(Default, Clone, Copy, SeedSide)]
struct LaneState {
    width: SwapGlide,
    pwm: SwapGlide,
    prev_phase: f32,
}

const P_PULSE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Phase-driven pulse",
    description: "The pulse wave of `$pulse`, following a phase input instead \
                  of its own pitch. Warp the phase with `$pWarp` to reshape the \
                  cycle before it is read.",
    categories: &[ReferenceCategory::Oscillator, ReferenceCategory::Phase],
    sections: &[],
    examples: &[DocExample {
        title: "Mirrored pulse sweep",
        code: r#"
            tone: $pPulse(
              $pWarp(
                $ramp('c3'),
                $phase.mirror($sine('0.3hz').range(0, 5)),
              ),
              { width: 1 },
            )
        "#,
    }],
};

#[module(name = "$pPulse", docs = P_PULSE_DOCS, args(phase))]
pub struct PPulseOscillator {
    outputs: PPulseOscillatorOutputs,
    lane_state: Box<[LaneState]>,
    params: PPulseOscillatorParams,
}

impl PPulseOscillator {
    fn update(&mut self, sample_rate: f32) {
        let num_lanes = self.lane_count();

        for lane in 0..num_lanes {
            let state = &mut self.lane_state[lane];

            state.width.update(
                self.params.width.value_or(lane, 2.5),
                self.params.width.glide_mark(lane),
                sample_rate,
            );
            state.pwm.update(
                self.params.pwm.value_or(lane, 0.0),
                self.params.pwm.glide_mark(lane),
                sample_rate,
            );
            let width = (*state.width + *state.pwm).clamp(0.0, 5.0);

            let phase = wrap(0.0..1.0, self.params.phase.get_value(lane));

            // Derive phase increment from external phasor
            let mut phase_increment = phase - state.prev_phase;
            if phase_increment < -0.5 {
                phase_increment += 1.0;
            } else if phase_increment > 0.5 {
                phase_increment -= 1.0;
            }
            phase_increment = phase_increment.abs().clamp(0.0, 0.5);

            state.prev_phase = phase;

            // Pulse width (0.0 to 1.0, 0.5 is square wave)
            let pulse_width = (width / 5.0).clamp(0.01, 0.99);

            // Naive pulse wave
            let mut pulse = if phase < pulse_width { 1.0 } else { -1.0 };

            // Apply PolyBLEP at the rising edge (phase = 0)
            pulse += poly_blep(phase, phase_increment);

            // Apply PolyBLEP at the falling edge (phase = pulse_width)
            pulse -= poly_blep(
                if phase >= pulse_width {
                    phase - pulse_width
                } else {
                    phase - pulse_width + 1.0
                },
                phase_increment,
            );

            self.outputs.sample.set(lane, pulse * 5.0);
        }
    }
}

/// PolyBLEP (Polynomial Band-Limited Step) correction.
/// Smooths step discontinuities by replacing the hard edge with a
/// polynomial residual within one sample of the transition.
#[inline(always)]
fn poly_blep(phase: f32, phase_increment: f32) -> f32 {
    if phase_increment < 1.0e-7 {
        return 0.0;
    }
    if phase < phase_increment {
        let t = phase / phase_increment;
        return t + t - t * t - 1.0;
    } else if phase > 1.0 - phase_increment {
        let t = (phase - 1.0) / phase_increment;
        return t * t + t + t + 1.0;
    }
    0.0
}

message_handlers!(impl PPulseOscillator {});
