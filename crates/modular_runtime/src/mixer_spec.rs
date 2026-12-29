//! The mixer a [`PatchGraph`] carries beside its modules: each strip's place,
//! mute and solo. The engine turns a sound strip's into the gate it plays
//! through, and a picture strip's into whether its layer shows. How a picture
//! mixes is here too, since no module plays it.

use napi_derive::napi;
use serde::{Deserialize, Serialize};

#[cfg(doc)]
use crate::types::PatchGraph;

/// Which mixer channel a [`MixerStripSpec`] is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(string_enum = "camelCase")]
pub enum StripKind {
    Track,
    Group,
    Bus,
}

/// One track, group, or bus channel strip of sound in [`PatchMixerSpec`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct MixerStripSpec {
    pub key: String,
    #[napi(ts_type = "string")]
    pub kind: StripKind,
    /// The key of the group this strip plays into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub mute: bool,
    pub solo: bool,
    /// The `$signal` whose value is this strip's gate.
    pub mute_module_id: String,
}

/// How a video track's picture covers the ones under it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(string_enum = "camelCase")]
pub enum VideoBlend {
    Normal,
    Add,
    Screen,
    Multiply,
    Difference,
    Lighten,
    Darken,
    Overlay,
    SoftLight,
    HardLight,
    ColorDodge,
    ColorBurn,
}

/// What the numeric options of a video track are set to, as the patch or the
/// mixer writes them. In a patch, `None` is an option that a sound signal or a
/// slider sets, whose value only the renderer knows; in an edit, one that stays
/// as it is. The renderer holds each value in its range.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[napi(object)]
pub struct VideoLevels {
    /// 0 is unseen, 1 is the picture as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    /// How far the picture moves right, in widths of the frame.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    /// How far the picture moves up, in heights of the frame.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    /// The size of the picture about its center. 1 fills the frame.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zoom: Option<f64>,
    /// Turns added to every hue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hue: Option<f64>,
    /// 0 is gray, 1 is the picture's own colors.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saturation: Option<f64>,
}

impl VideoLevels {
    /// Each level with its name, as a patch writes it.
    pub fn named(&self) -> [(&'static str, Option<f64>); 6] {
        self.clone().named_mut().map(|(name, level)| (name, *level))
    }

    /// Each level to change, with its name.
    pub fn named_mut(&mut self) -> [(&'static str, &mut Option<f64>); 6] {
        let Self {
            opacity,
            x,
            y,
            zoom,
            hue,
            saturation,
        } = self;
        [
            ("opacity", opacity),
            ("x", x),
            ("y", y),
            ("zoom", zoom),
            ("hue", hue),
            ("saturation", saturation),
        ]
    }
}

/// One video track in [`VideoMixerSpec`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct VideoStripSpec {
    /// The track's key, which no sound strip of the patch shares.
    pub key: String,
    /// The number of the picture this track shows in, through the groups around
    /// it, up to 15. 0 is the screen.
    pub picture: u32,
    /// The key of the group's strip this track plays into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// Other tracks can play into this one.
    #[serde(default)]
    pub is_group: bool,
    pub mute: bool,
    pub solo: bool,
    pub blend: VideoBlend,
    pub levels: VideoLevels,
}

/// The video tracks of a patch, in source order: the lowest layer first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct VideoMixerSpec {
    pub strips: Vec<VideoStripSpec>,
    /// The opacity of the finished screen, over black. `None` when a sound
    /// signal or a slider sets it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_opacity: Option<f64>,
}

/// Every strip of a patch's mixer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct PatchMixerSpec {
    /// The strips of sound, in source order.
    pub strips: Vec<MixerStripSpec>,
    /// The patch's pictures. `None` when it has no video track.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoMixerSpec>,
}
