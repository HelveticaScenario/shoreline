//! The slots, mixer and control groups a [`PatchGraph`] carries beside its
//! modules.

use napi_derive::napi;
use serde::{Deserialize, Serialize};

#[cfg(doc)]
use crate::types::PatchGraph;

/// What a top-level patch statement declares, as a [`PatchSlotSpec`] records it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(string_enum = "camelCase")]
pub enum SlotKind {
    Const,
    Statement,
    Track,
    Group,
    Bus,
    GlobalSetting,
    GlobalCall,
}

/// Which mixer channel a [`MixerStripSpec`] is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(string_enum = "camelCase")]
pub enum StripKind {
    Track,
    Group,
    Bus,
}

/// The modules one top-level patch statement owns, inside a [`PatchGraph`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct PatchSlotSpec {
    /// Canonical slot ID (`"const:lfo"`, `"track:bass"`, `"setting:$setTempo"`).
    pub id: String,
    #[napi(ts_type = "string")]
    pub kind: SlotKind,
    /// Top-level binding name, when this slot declares one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Module IDs owned exclusively by this slot.
    pub module_ids: Vec<String>,
    /// Hard upstream `const` slot IDs this slot depends on.
    #[serde(default)]
    pub hard_deps: Vec<String>,
    /// Symbolic mixer slot IDs (`TrackTap` / `$group` / `$bus`) referenced.
    #[serde(default)]
    pub symbolic_deps: Vec<String>,
}

/// First-class control group hierarchy and control membership inside a [`PatchGraph`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct ControlGroupSpec {
    /// Hierarchy path segments, outermost first (e.g. `["drums", "kick"]`).
    pub path: Vec<String>,
    /// Owning top-level slot ID (`"track:kick"`, `"const:lfo"`), when bound to a slot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_id: Option<String>,
    /// Backing module IDs (`__slider_*`, `__button_*`) belonging to this group.
    pub control_module_ids: Vec<String>,
}

/// One outgoing bus send on a [`MixerStripSpec`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct MixerSendSpec {
    pub bus_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level_module_id: Option<String>,
    pub level: f64,
}

/// One track, group, or bus channel strip in [`PatchMixerSpec`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct MixerStripSpec {
    pub key: String,
    #[napi(ts_type = "string")]
    pub kind: StripKind,
    pub base_channel: u32,
    /// 1 (mono) or 2 (stereo).
    pub channels: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub mute: bool,
    pub solo: bool,
    pub tap_module_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate_module_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mute_module_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gain_module_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pan_module_id: Option<String>,
    #[serde(default)]
    pub sends: Vec<MixerSendSpec>,
}

/// First-class patch mixer, group, bus, and final-mix routing specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct PatchMixerSpec {
    pub strips: Vec<MixerStripSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_gain_module_id: Option<String>,
    pub output_module_id: String,
}

/// Live structural snapshot returned by `Synthesizer::get_patch_structure`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct PatchStructureSnapshot {
    pub slots: Vec<PatchSlotSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mixer: Option<PatchMixerSpec>,
    pub control_groups: Vec<ControlGroupSpec>,
}
