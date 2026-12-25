//! Cartesian-to-polar converter.

use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal};
use modular_runtime::reference_category::ReferenceCategory;

/// Phase output volts per degree: a full turn spans −10 V to +10 V.
const VOLTS_PER_DEGREE: f32 = 1.0 / 18.0;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct PolarParams {
    #[input("horizontal coordinate, the in-phase signal of a pair", type = audio)]
    x: PolySignal,
    #[input("vertical coordinate, the quadrature signal of a pair", type = audio)]
    y: PolySignal,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PolarOutputs {
    #[output(
        "magnitude",
        "distance of (x, y) from 0 V, never negative: the envelope of a quadrature pair",
        type = cv,
        default
    )]
    magnitude: PolyOutput,
    #[output(
        "phase",
        "angle of (x, y) at 18° per volt, 0 V along positive x; jumps between ±10 V where x is negative and y crosses 0 V",
        type = cv,
        range = (-10.0, 10.0)
    )]
    phase: PolyOutput,
}

const POLAR_DOCS: ModuleDocs = ModuleDocs {
    summary: "Cartesian to polar converter",
    description: "Reads two signals as a point and gives its distance and angle. Fed a \
                  sine and cosine pair, `magnitude` follows their envelope and `phase` \
                  ramps once per cycle; fed unrelated audio, both make harsh, rich \
                  waveshaping. `phase` reaches ±10 V, so turn it down before an output.",
    categories: &[ReferenceCategory::Math, ReferenceCategory::Distortion],
    sections: &[],
    examples: &[
        DocExample {
            title: "Phase as a waveshaper",
            code: "bass: $polar($sine('c2'), $saw('c3'))._phase.amp(2)",
        },
        DocExample {
            title: "Envelope follower",
            code: r#"
                const kick = $tr808.kick($clock._beatTrigger)
                const h = $hilbert(kick)
                bass: $saw('c2').lpf($polar(h, h._imag).div(2).add('c3'))
            "#,
        },
    ],
};

#[module(name = "$polar", docs = POLAR_DOCS, args(x, y), experimental)]
pub struct Polar {
    outputs: PolarOutputs,
    params: PolarParams,
}

/// The angle of `(x, y)` in phase-output volts. Adding 0 turns −0 into +0, so
/// a silenced pair rests at 0 V whatever signs its zeros carry.
#[inline]
fn phase(x: f32, y: f32) -> f32 {
    (y + 0.0).atan2(x + 0.0).to_degrees() * VOLTS_PER_DEGREE
}

impl Polar {
    fn update(&mut self, _sample_rate: f32) {
        let connected = self.connected();
        for lane in 0..self.lane_count() {
            let x = self.params.x.get_value(lane);
            let y = self.params.y.get_value(lane);
            if connected.magnitude {
                self.outputs.magnitude.set(lane, x.hypot(y));
            }
            if connected.phase {
                self.outputs.phase.set(lane, phase(x, y));
            }
        }
    }
}

message_handlers!(impl Polar {});

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_reads_18_degrees_per_volt() {
        let cases = [
            ((1.0, 0.0), 0.0),
            ((1.0, 1.0), 2.5),
            ((0.0, 1.0), 5.0),
            ((0.0, -1.0), -5.0),
            ((-1.0, 1e-9), 10.0),
            ((-1.0, -1e-9), -10.0),
        ];
        for ((x, y), volts) in cases {
            let phase = phase(x, y);
            assert!((phase - volts).abs() < 1e-5, "({x}, {y}): {phase}");
        }
    }

    #[test]
    fn a_silenced_pair_rests_at_zero_phase() {
        for (x, y) in [(0.0, 0.0), (-0.0, 0.0), (0.0, -0.0), (-0.0, -0.0)] {
            assert_eq!(phase(x, y), 0.0, "({x:?}, {y:?})");
        }
    }
}
