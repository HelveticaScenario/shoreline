//! Live playhead, output, keyframe values and curve controls of a `$keyframes`
//! showing its editor, published to the editor panel so it can draw the playhead
//! and the keyframes and curves that cables drive.

use std::any::Any;

use serde_json::{Value, json};

use super::MAX_LIVE_KEYFRAMES;
use modular_runtime::module_state::{ModuleLiveState, ModuleStateMeta};
use modular_runtime::poly::PORT_MAX_LANES;

/// Live keyframe values for the editor, with room for every lane and
/// `MAX_LIVE_KEYFRAMES` keyframes per lane. It is allocated on the main
/// thread, so adding or removing keyframes never reallocates it on the audio
/// thread, which only overwrites it.
pub(super) struct KeyframesLiveState {
    /// The most keyframes any lane wrote since the last reset; at most
    /// `MAX_LIVE_KEYFRAMES`.
    keyframes: usize,
    playhead: Vec<f32>,
    value: Vec<f32>,
    /// One fixed-size row per lane; the editor reads the first `keyframes`
    /// values of each written lane.
    values: Vec<[f32; MAX_LIVE_KEYFRAMES]>,
    /// Each keyframe's curve controls, laid out like `values`. A lane that
    /// writes fewer curves than values reads zeros for the rest.
    curves: Vec<[[f32; 4]; MAX_LIVE_KEYFRAMES]>,
    /// Lanes written since the last reset.
    used: usize,
}

impl KeyframesLiveState {
    fn new() -> Self {
        Self {
            keyframes: 0,
            playhead: vec![0.0; PORT_MAX_LANES],
            value: vec![0.0; PORT_MAX_LANES],
            values: vec![[0.0; MAX_LIVE_KEYFRAMES]; PORT_MAX_LANES],
            curves: vec![[[0.0; 4]; MAX_LIVE_KEYFRAMES]; PORT_MAX_LANES],
            used: 0,
        }
    }

    /// Record lane `l`; keyframes past `MAX_LIVE_KEYFRAMES` are dropped.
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
        let mut n = 0;
        for (dst, v) in self.values[l].iter_mut().zip(keyframe_values) {
            *dst = v;
            n += 1;
        }
        let mut nc = 0;
        for (dst, c) in self.curves[l].iter_mut().zip(curves) {
            *dst = c;
            nc += 1;
        }
        if nc < n {
            self.curves[l][nc..n].fill([0.0; 4]);
        }
        self.keyframes = self.keyframes.max(n);
        self.used = self.used.max(l + 1);
    }
}

impl ModuleLiveState for KeyframesLiveState {
    fn reset(&mut self) {
        self.keyframes = 0;
        self.used = 0;
    }

    /// Polls snapshot the slot under the lock the audio thread also takes, so
    /// only the written lanes are copied.
    fn clone_box(&self) -> Box<dyn ModuleLiveState> {
        Box::new(Self {
            keyframes: self.keyframes,
            playhead: self.playhead[..self.used].to_vec(),
            value: self.value[..self.used].to_vec(),
            values: self.values[..self.used].to_vec(),
            curves: self.curves[..self.used].to_vec(),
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
        let values: Vec<&[f32]> = live.values[..live.used]
            .iter()
            .map(|row| &row[..live.keyframes])
            .collect();
        let curves: Vec<&[[f32; 4]]> = live.curves[..live.used]
            .iter()
            .map(|row| &row[..live.keyframes])
            .collect();
        json!({
            "keyframesLive": {
                "playhead": &live.playhead[..live.used],
                "value": &live.value[..live.used],
                "values": values,
                "curves": curves,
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
    Some((
        Box::new(KeyframesLiveState::new()),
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
    fn json_carries_only_written_lanes_and_keyframes() {
        let mut live = KeyframesLiveState::new();
        live.write_lane(
            0,
            0.25,
            1.5,
            [1.0, 2.0].into_iter(),
            [[1.0, 0.0, 0.0, 0.0], [2.0, 3.0, 4.0, 5.0]].into_iter(),
        );
        live.write_lane(1, 0.5, 2.5, [3.0, 4.0].into_iter(), std::iter::empty());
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

    #[test]
    fn live_state_holds_keyframes_added_after_it_was_built() {
        let (mut live, meta) = keyframes_state_builder(&json!({ "keyframes": [0, 1] })).unwrap();
        let state = live
            .as_any_mut()
            .downcast_mut::<KeyframesLiveState>()
            .unwrap();
        state.write_lane(
            0,
            0.0,
            0.0,
            [1.0, 2.0, 3.0, 4.5, 5.0].into_iter(),
            std::iter::empty(),
        );
        assert_eq!(
            meta.build_json(&*live)["keyframesLive"]["values"],
            json!([[1.0, 2.0, 3.0, 4.5, 5.0]])
        );
    }
}
