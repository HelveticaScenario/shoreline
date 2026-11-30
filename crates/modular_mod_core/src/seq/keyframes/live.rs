//! Live playhead, output, keyframe values and curve controls of a `$keyframes`
//! showing its editor, published to the editor panel so it can draw the playhead
//! and the keyframes and curves that cables drive.

use std::any::Any;

use serde_json::{Value, json};

use modular_runtime::module_state::{ModuleLiveState, ModuleStateMeta};
use modular_runtime::poly::PORT_MAX_LANES;

/// Sized from the params on the main thread, so the audio thread only
/// overwrites it.
pub(super) struct KeyframesLiveState {
    keyframes: usize,
    playhead: Vec<f32>,
    value: Vec<f32>,
    /// Lane-major: lane `l`'s keyframe values start at `l * keyframes`.
    values: Vec<f32>,
    /// Laid out like `values`.
    curves: Vec<[f32; 4]>,
    /// Lanes written since the last reset.
    used: usize,
}

impl KeyframesLiveState {
    fn new(keyframes: usize) -> Self {
        Self {
            keyframes,
            playhead: vec![0.0; PORT_MAX_LANES],
            value: vec![0.0; PORT_MAX_LANES],
            values: vec![0.0; PORT_MAX_LANES * keyframes],
            curves: vec![[0.0; 4]; PORT_MAX_LANES * keyframes],
            used: 0,
        }
    }

    /// Record lane `l`; keyframes past the slot's size are dropped.
    pub(super) fn write_lane(
        &mut self,
        l: usize,
        playhead: f32,
        value: f32,
        keyframe_values: impl Iterator<Item = f32>,
        curves: impl Iterator<Item = [f32; 4]>,
    ) {
        if l >= PORT_MAX_LANES {
            return;
        }
        self.playhead[l] = playhead;
        self.value[l] = value;
        let row = l * self.keyframes..(l + 1) * self.keyframes;
        for (dst, v) in self.values[row.clone()].iter_mut().zip(keyframe_values) {
            *dst = v;
        }
        for (dst, c) in self.curves[row].iter_mut().zip(curves) {
            *dst = c;
        }
        self.used = self.used.max(l + 1);
    }
}

impl ModuleLiveState for KeyframesLiveState {
    fn reset(&mut self) {
        self.used = 0;
    }

    /// Polls snapshot the slot under the lock the audio thread also takes, so
    /// only the written lanes are copied.
    fn clone_box(&self) -> Box<dyn ModuleLiveState> {
        Box::new(Self {
            keyframes: self.keyframes,
            playhead: self.playhead[..self.used].to_vec(),
            value: self.value[..self.used].to_vec(),
            values: self.values[..self.used * self.keyframes].to_vec(),
            curves: self.curves[..self.used * self.keyframes].to_vec(),
            used: self.used,
        })
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

pub(super) struct KeyframesLiveMeta;

impl ModuleStateMeta for KeyframesLiveMeta {
    /// Shape: `{ "keyframesLive": { "playhead": [..per lane], "value": [..per
    /// lane], "values": [[..per keyframe], ..per lane], "curves": [[[controls]
    /// ..per keyframe], ..per lane] } }`.
    fn build_json(&self, live: &dyn ModuleLiveState) -> Value {
        let Some(live) = live.as_any().downcast_ref::<KeyframesLiveState>() else {
            return Value::Null;
        };
        fn rows<T>(all: &[T], keyframes: usize, used: usize) -> Vec<&[T]> {
            if keyframes == 0 {
                vec![&[]; used]
            } else {
                all[..used * keyframes].chunks(keyframes).collect()
            }
        }
        json!({
            "keyframesLive": {
                "playhead": &live.playhead[..live.used],
                "value": &live.value[..live.used],
                "values": rows(&live.values, live.keyframes, live.used),
                "curves": rows(&live.curves, live.keyframes, live.used),
            }
        })
    }
}

/// Only keyframes showing a panel publish live values.
pub fn keyframes_state_builder(
    params: &Value,
) -> Option<(Box<dyn ModuleLiveState>, Box<dyn ModuleStateMeta>)> {
    if params.get("ui") == Some(&Value::Bool(false)) {
        return None;
    }
    let keyframes = params
        .get("keyframes")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    Some((
        Box::new(KeyframesLiveState::new(keyframes)),
        Box::new(KeyframesLiveMeta),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builder_skips_keyframes_hiding_the_editor() {
        assert!(keyframes_state_builder(&json!({ "keyframes": [0, 1], "ui": false })).is_none());
        assert!(keyframes_state_builder(&json!({ "keyframes": [0, 1] })).is_some());
    }

    #[test]
    fn json_carries_only_written_lanes() {
        let mut live = KeyframesLiveState::new(2);
        live.write_lane(
            0,
            0.25,
            1.5,
            [1.0, 2.0].into_iter(),
            [[1.0, 0.0, 0.0, 0.0], [2.0, 3.0, 4.0, 5.0]].into_iter(),
        );
        live.write_lane(1, 0.5, 2.5, [3.0, 4.0, 5.0].into_iter(), std::iter::empty());
        live.write_lane(
            PORT_MAX_LANES,
            0.0,
            0.0,
            std::iter::empty(),
            std::iter::empty(),
        );
        let expected = json!({ "keyframesLive": {
            "playhead": [0.25, 0.5],
            "value": [1.5, 2.5],
            "values": [[1.0, 2.0], [3.0, 4.0]],
            "curves": [[[1.0, 0.0, 0.0, 0.0], [2.0, 3.0, 4.0, 5.0]], [[0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]]],
        } });
        assert_eq!(KeyframesLiveMeta.build_json(&live), expected);
        assert_eq!(KeyframesLiveMeta.build_json(&*live.clone_box()), expected);
        live.reset();
        assert_eq!(
            KeyframesLiveMeta.build_json(&live),
            json!({ "keyframesLive": {
                "playhead": [],
                "value": [],
                "values": [],
                "curves": [],
            } })
        );
    }
}
