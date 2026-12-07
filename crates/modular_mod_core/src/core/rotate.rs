//! Rotate each stereo lane as a point in the plane.

use std::f32::consts::TAU;

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::sanitize;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PairSignal, PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct RotateParams {
    #[input("the point to turn: left is x, right is y", type = audio)]
    input: PairSignal,
    #[input(
        "how far to turn, counterclockwise: 0 not at all, 5 a full turn",
        type = control,
        control_range = (0.0, 5.0),
        fold,
    )]
    angle: PolySignal,
    #[input(
        "the point to turn around: left is x, right is y",
        type = control,
        default = 0.0,
        control_range = (-5.0, 5.0),
    )]
    #[deserr(default)]
    origin: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct RotateOutputs {
    #[output("output", "each lane turned around the origin", type = cv, default)]
    sample: PolyOutput,
}

const ROTATE_DOCS: ModuleDocs = ModuleDocs {
    summary: "Rotate stereo as a vector",
    description: "Treats each stereo lane as a point, left as x and right as y, and turns it \
                  around `origin` by `angle`. A mono input sits on the diagonal, so turning \
                  it spreads it across the stereo field.",
    categories: &[ReferenceCategory::Math, ReferenceCategory::Mixer],
    sections: &[],
    examples: &[
        DocExample {
            title: "A spinning stereo image",
            code: r#"
                keys: $rotate(
                  $stereo($saw('c3'), $saw('g3')),
                  $saw('0.1hz').range(0, 5),
                )
            "#,
        },
        DocExample {
            title: "Swinging around an offset centre",
            code: r#"
                keys: $rotate(
                  $stereo($sine('c3'), $sine('e3')),
                  $sine('0.2hz').range(0, 5),
                  $stereo(1, -1),
                )
            "#,
        },
    ],
};

#[module(name = "$rotate", docs = ROTATE_DOCS, args(input, angle, origin), stereo = stereo, experimental)]
pub struct Rotate {
    outputs: RotateOutputs,
    params: RotateParams,
    lane_state: Box<[RotateLane]>,
}

#[derive(Default)]
struct RotateLane {
    angle: SwapGlide,
    origin: [SwapGlide; 2],
}

/// `point` turned around `origin` by `turns` of a full circle,
/// counterclockwise with x to the right and y up.
#[inline]
fn rotate([x, y]: [f32; 2], [ox, oy]: [f32; 2], turns: f32) -> [f32; 2] {
    let (sin, cos) = (turns * TAU).sin_cos();
    let (dx, dy) = (x - ox, y - oy);
    [ox + dx * cos - dy * sin, oy + dx * sin + dy * cos]
}

impl Rotate {
    fn update(&mut self, sample_rate: f32) {
        let p = &self.params;
        // Lane `l` side `c` is lane `l * 2 + c`.
        let lanes = self.lane_count() / 2;
        for (lane, glides) in self.lane_state.iter_mut().enumerate().take(lanes) {
            // A stereo angle turns each lane by its sides' average.
            let angle = 0.5 * (p.angle.get_value(lane * 2) + p.angle.get_value(lane * 2 + 1));
            let angle = glides
                .angle
                .follow(angle, p.angle.glide_mark(lane * 2), sample_rate);
            let origin = std::array::from_fn(|side| {
                let at = lane * 2 + side;
                glides.origin[side].follow(
                    p.origin.value_or(at, 0.0),
                    p.origin.glide_mark(at),
                    sample_rate,
                )
            });
            let [x, y] = rotate(p.input.get_pair(lane), origin, angle / 5.0);
            self.outputs.sample.set(lane * 2, sanitize(x));
            self.outputs.sample.set(lane * 2 + 1, sanitize(y));
        }
    }
}

message_handlers!(impl Rotate {});

#[cfg(test)]
mod tests {
    use super::rotate;

    fn close(a: [f32; 2], b: [f32; 2]) -> bool {
        (a[0] - b[0]).abs() < 1e-5 && (a[1] - b[1]).abs() < 1e-5
    }

    #[test]
    fn no_turn_leaves_a_point_where_it_is() {
        assert_eq!(rotate([0.3, -0.7], [0.0, 0.0], 0.0), [0.3, -0.7]);
    }

    #[test]
    fn a_quarter_turn_moves_x_onto_y() {
        assert!(close(rotate([1.0, 0.0], [0.0, 0.0], 0.25), [0.0, 1.0]));
        assert!(close(rotate([0.0, 1.0], [0.0, 0.0], 0.25), [-1.0, 0.0]));
    }

    #[test]
    fn a_full_turn_comes_back() {
        assert!(close(rotate([0.3, -0.7], [0.0, 0.0], 1.0), [0.3, -0.7]));
    }

    #[test]
    fn the_point_turns_around_the_origin() {
        assert!(close(rotate([2.0, 1.0], [1.0, 1.0], 0.5), [0.0, 1.0]));
        assert_eq!(rotate([1.0, 1.0], [1.0, 1.0], 0.3), [1.0, 1.0]);
    }
}
