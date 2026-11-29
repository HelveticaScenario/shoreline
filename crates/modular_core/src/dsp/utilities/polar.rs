//! Cartesian-to-polar converter.

use deserr::Deserr;
use schemars::JsonSchema;

use crate::module_docs::{DocExample, ModuleDocs};
use crate::poly::{PolyOutput, PolySignal};
use crate::reference_category::ReferenceCategory;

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

/// The distance of `(x, y)` from the origin, and its angle in phase-output
/// volts.
#[inline]
fn polar(x: f32, y: f32) -> (f32, f32) {
    (x.hypot(y), y.atan2(x).to_degrees() * VOLTS_PER_DEGREE)
}

impl Polar {
    fn update(&mut self, _sample_rate: f32) {
        let connected = self.connected();
        for lane in 0..self.lane_count() {
            let x = self.params.x.get_value(lane);
            let y = self.params.y.get_value(lane);
            let (magnitude, phase) = polar(x, y);
            if connected.magnitude {
                self.outputs.magnitude.set(lane, magnitude);
            }
            if connected.phase {
                self.outputs.phase.set(lane, phase);
            }
        }
    }
}

message_handlers!(impl Polar {});

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn magnitude_is_the_distance_from_zero() {
        assert_eq!(polar(3.0, 4.0).0, 5.0);
        assert_eq!(polar(-3.0, -4.0).0, 5.0);
        assert_eq!(polar(0.0, 0.0).0, 0.0);
    }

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
            let phase = polar(x, y).1;
            assert!((phase - volts).abs() < 1e-5, "({x}, {y}): {phase}");
        }
    }
}
