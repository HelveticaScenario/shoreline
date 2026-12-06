mod curve;
mod live;
mod params;

use curve::KeyframeCurve;
use deserr::Deserr;
pub use live::keyframes_state_builder;
use params::KeyframeList;
use schemars::JsonSchema;

use modular_runtime::module_docs::{DocExample, DocSection, ModuleDocs};
use modular_runtime::poly::PORT_MAX_LANES;
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{LaneSum, PolyOutput};

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct KeyframesParams {
    #[input(
        "values to move through: a bare value is spaced evenly, `[value, position]` sits at a position from 0 to 1, and `[value, position, curve]` or `[value, null, curve]` shapes the segment after it"
    )]
    keyframes: KeyframeList,
    #[input(
        "position along the keyframes; they start again at each whole number, so by default they loop every bar",
        type = control,
        control_range = (0.0, 1.0)
    )]
    #[default_connection(module = RootClock, port = "playhead", lane = 0)]
    #[deserr(default)]
    playhead: Option<LaneSum>,
    #[input(
        "curve from the last keyframe across the loop into the first, shaped by the last keyframe's curve; off holds each end"
    )]
    #[serde(default = "modular_dsp_common::utils::default_true")]
    #[deserr(default = modular_dsp_common::utils::default_true())]
    wrap: bool,
    #[input("show a keyframe editor under the call")]
    #[serde(default = "modular_dsp_common::utils::default_true")]
    #[deserr(default = modular_dsp_common::utils::default_true())]
    ui: bool,
}

fn derive_keyframes_lane_count(params: &KeyframesParams) -> usize {
    params
        .keyframes
        .frames
        .iter()
        .map(|kf| {
            kf.value
                .lanes()
                .max(kf.curve.as_ref().map_or(0, KeyframeCurve::lanes))
        })
        .max()
        .unwrap_or(0)
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct KeyframesOutputs {
    #[output(
        "output",
        "the value at the current position, curved between keyframes",
        type = cv,
        default
    )]
    sample: PolyOutput,
}

const KEYFRAMES_DOCS: ModuleDocs = ModuleDocs {
    summary: "Keyframed automation curve",
    description: "Draws a curve through keyframes and plays it once every bar, for automation \
                  that rises and falls at set points: a filter that opens over the bar, a \
                  swell into the downbeat.",
    categories: &[ReferenceCategory::Sequencer, ReferenceCategory::Modulation],
    sections: &[
        DocSection {
            title: "Curves",
            body: "A keyframe's curve shapes the segment after it, which is straight without one. \
               A number from -5 to 5 bends it: positive starts slowly, negative starts fast. \
               `[length1, angle1, length2, angle2]` is a cubic bezier whose handles hang from \
               each keyframe: length 0 to 5 reaches across the whole segment flat, or 10 V \
               straight up or down, and angle -5 to 5 points from straight down through along \
               the segment (0) to straight up. `[length, angle]` is a quadratic whose one \
               control point hangs from the middle of the line between the keyframes, angle 0 \
               straight up and 5 straight down. Two keyframes at the same position jump from \
               one value to the other. Any number in a curve can be a signal.",
            table: None,
            examples: &[],
        },
        DocSection {
            title: "Editing in the keyframe editor",
            body: "Drag a keyframe to move it (Alt keeps it on one axis, Shift takes it off the \
               grid), double-click empty space to add one, and double-click a keyframe or \
               press Delete to remove it. Drag a curve's handles to shape it: Ctrl-drag a \
               cubic handle to mirror the one across its keyframe, and Ctrl+Shift-drag to keep \
               the curve smooth but leave the other handle's length. With the pen button on, a \
               drag paints each grid cell it crosses as a step, or a ramp up from or down to 0. \
               Changes play right away and are written into your code; press ? in the editor \
               for this list.",
            table: None,
            examples: &[],
        },
    ],
    examples: &[
        DocExample {
            title: "Filter that opens and closes each bar",
            code: r#"
            const cutoff = $keyframes([
              ['c3', 0, 3],
              ['c6', 0.75, [4, 0, 2, 4]],
              ['c3', 1],
            ])
            bass: $saw('c2').lpf(cutoff, 3)
        "#,
        },
        DocExample {
            title: "Evenly spaced swell, edited in place",
            code: r#"
            const level = $keyframes([0, 5, 2, 0])
            lead: $sine('c4').amp(level)
        "#,
        },
        DocExample {
            title: "Four-bar riser into the drop",
            code: r#"
            const rise = {
              playhead: $clock._playhead.mul(0.25),
              wrap: false,
            }
            riser: $noise('white')
              .bpf($keyframes(['c5', 'c9'], rise), 3)
              .amp($keyframes([0, 5], rise))
        "#,
        },
    ],
};

/// Keyframes past this many report no live value to the editor.
pub const MAX_LIVE_KEYFRAMES: usize = 32;

/// What a lane showing the editor last played, recorded in `update` because cables
/// read between renders do not hold the samples just played.
#[derive(Clone, Copy, Default, SeedSide)]
struct KeyframesLane {
    playhead: f32,
    value: f32,
    keyframe_values: [f32; MAX_LIVE_KEYFRAMES],
    /// Each keyframe's curve controls, as `KeyframeCurve::controls`.
    curve_controls: [[f32; 4]; MAX_LIVE_KEYFRAMES],
}

#[module(name = "$keyframes", docs = KEYFRAMES_DOCS, args(keyframes), lanes_derive = derive_keyframes_lane_count, stateful)]
pub struct Keyframes {
    outputs: KeyframesOutputs,
    lane_state: Box<[KeyframesLane]>,
    params: KeyframesParams,
}

impl Keyframes {
    /// The position within the current pass: the playhead's fractional part,
    /// taken in f64 because the clock's bar count grows without bound.
    fn playhead_at(&self, lane: usize) -> f32 {
        let bars = self
            .params
            .playhead
            .as_ref()
            .map_or(0.0, |p| p.get_side_f64(lane % self.channels()));
        (bars - bars.floor()) as f32
    }

    fn value_at(&self, lane: usize, t: f32) -> f32 {
        let frames = &self.params.keyframes.frames;
        let positions = &self.params.keyframes.positions;
        let (Some(first), Some(last)) = (frames.first(), frames.last()) else {
            return 0.0;
        };
        let (p_first, p_last) = (positions[0], positions[positions.len() - 1]);
        let (curr, next, start, end, t) = if frames.len() == 1 {
            return first.value.get_value(lane);
        } else if t < p_first || t >= p_last {
            if !self.params.wrap {
                return if t < p_first { first } else { last }.value.get_value(lane);
            }
            // The wrap segment runs from the last keyframe to the first one a
            // loop later, so before the first keyframe t is a loop on.
            let t = if t < p_first { t + 1.0 } else { t };
            (last, first, p_last, p_first + 1.0, t)
        } else {
            // The segment [idx, idx + 1] holds t: positions[idx] <= t < positions[idx + 1].
            let idx = (positions.partition_point(|&p| p <= t) - 1).min(frames.len() - 2);
            (
                &frames[idx],
                &frames[idx + 1],
                positions[idx],
                positions[idx + 1],
                t,
            )
        };
        let span = (end - start).max(f32::EPSILON);
        let local_t = ((t - start) / span).clamp(0.0, 1.0);
        let from = curr.value.get_value(lane);
        let to = next.value.get_value(lane);
        curr.curve
            .as_ref()
            .map_or(from + (to - from) * local_t, |c| {
                c.value(lane, local_t, from, to)
            })
    }

    fn update(&mut self, _sample_rate: f32) {
        for lane in 0..self.lane_count() {
            let t = self.playhead_at(lane);
            let value = self.value_at(lane, t);
            self.outputs.sample.set(lane, value);
            if self.params.ui
                && let Some(ls) = self.lane_state.get_mut(lane)
            {
                ls.playhead = t;
                ls.value = value;
                // Constant keyframes are read from the params when published.
                if !self.params.keyframes.cabled {
                    continue;
                }
                for ((value, controls), kf) in ls
                    .keyframe_values
                    .iter_mut()
                    .zip(ls.curve_controls.iter_mut())
                    .zip(&self.params.keyframes.frames)
                {
                    *value = kf.value.get_value(lane);
                    *controls = kf.curve.as_ref().map_or([0.0; 4], |c| c.controls(lane));
                }
            }
        }
    }
}

impl modular_runtime::types::StatefulModule for Keyframes {
    /// Publish each lane's playhead, output and keyframe values for the editor panel.
    fn write_module_state(&self, out: &mut dyn modular_runtime::module_state::ModuleLiveState) {
        let Some(out) = out.as_any_mut().downcast_mut::<live::KeyframesLiveState>() else {
            return;
        };
        modular_runtime::module_state::ModuleLiveState::reset(out);
        let n = self.params.keyframes.frames.len().min(MAX_LIVE_KEYFRAMES);
        let frames = &self.params.keyframes.frames[..n];
        for (lane, ls) in self.lane_state.iter().take(PORT_MAX_LANES).enumerate() {
            if self.params.keyframes.cabled {
                out.write_lane(
                    lane,
                    ls.playhead,
                    ls.value,
                    ls.keyframe_values[..n].iter().copied(),
                    ls.curve_controls[..n].iter().copied(),
                );
            } else {
                out.write_lane(
                    lane,
                    ls.playhead,
                    ls.value,
                    frames.iter().map(|kf| kf.value.get_value(lane)),
                    frames
                        .iter()
                        .map(|kf| kf.curve.as_ref().map_or([0.0; 4], |c| c.controls(lane))),
                );
            }
        }
    }
}

message_handlers!(impl Keyframes {});
