mod curve;
mod live;
mod params;

use curve::KeyframeCurve;
use deserr::Deserr;
pub use live::keyframes_state_builder;
use params::KeyframeList;
use schemars::JsonSchema;

use crate::module_docs::{DocExample, DocSection, ModuleDocs};
use crate::poly::PORT_MAX_LANES;
use crate::reference_category::ReferenceCategory;
use crate::{LaneSum, PolyOutput};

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
        range = (0.0, ..),
        control_range = (0.0, 1.0)
    )]
    #[default_connection(module = RootClock, port = "playhead", lane = 0)]
    #[deserr(default)]
    playhead: Option<LaneSum>,
    #[input("show a keyframe editor under the call")]
    #[serde(default = "crate::dsp::utils::default_true")]
    #[deserr(default = crate::dsp::utils::default_true())]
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
    sections: &[DocSection {
        title: "Curves",
        body: "A keyframe's curve shapes the segment after it, which is straight without one. \
               A number from -5 to 5 bends it: positive starts slowly, negative starts fast. \
               `[x, y]` is a quadratic bezier and `[x1, y1, x2, y2]` a cubic, their control \
               points 0 to 5 across the segment: x along its time, y up its rise, which may \
               reach past the keyframes to overshoot. `'step'` holds until the next keyframe. \
               Any number in a curve can be a signal. In the editor, drag a curve's handles to \
               shape it; with link on, neighbouring cubics stay smooth through their keyframe, \
               and Shift-drag mirrors the handle across it.",
        table: None,
        examples: &[],
    }],
    examples: &[
        DocExample {
            title: "Filter that opens and closes each bar",
            code: r#"
            const cutoff = $keyframes([
              ['c3', 0, 3],
              ['c6', 0.75, [0, 0, 2.5, 7]],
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
        if frames.len() == 1 || t <= positions[0] {
            return first.value.get_value(lane);
        }
        if t >= positions[positions.len() - 1] {
            return last.value.get_value(lane);
        }
        // The segment [idx, idx + 1] holds t: positions[idx] <= t < positions[idx + 1].
        let idx = (positions.partition_point(|&p| p <= t) - 1).min(frames.len() - 2);
        let curr = &frames[idx];
        let next = &frames[idx + 1];
        let span = (positions[idx + 1] - positions[idx]).max(f32::EPSILON);
        let local_t = ((t - positions[idx]) / span).clamp(0.0, 1.0);
        let ease = curr
            .curve
            .as_ref()
            .map_or(local_t, |c| c.ease(lane, local_t));
        let from = curr.value.get_value(lane);
        from + (next.value.get_value(lane) - from) * ease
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

impl crate::types::StatefulModule for Keyframes {
    /// Publish each lane's playhead, output and keyframe values for the editor panel.
    fn write_module_state(&self, out: &mut dyn crate::module_state::ModuleLiveState) {
        let Some(out) = out.as_any_mut().downcast_mut::<live::KeyframesLiveState>() else {
            return;
        };
        crate::module_state::ModuleLiveState::reset(out);
        let n = self.params.keyframes.frames.len().min(MAX_LIVE_KEYFRAMES);
        for (lane, ls) in self.lane_state.iter().take(PORT_MAX_LANES).enumerate() {
            out.write_lane(
                lane,
                ls.playhead,
                ls.value,
                ls.keyframe_values[..n].iter().copied(),
                ls.curve_controls[..n].iter().copied(),
            );
        }
    }
}

message_handlers!(impl Keyframes {});
