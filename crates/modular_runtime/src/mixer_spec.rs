//! The mixer a [`PatchGraph`] carries beside its modules: each strip's place,
//! mute and solo, which the engine turns into the strip's gate.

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

/// One track, group, or bus channel strip in [`PatchMixerSpec`].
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

/// Every strip of a patch's mixer, in source order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[napi(object)]
pub struct PatchMixerSpec {
    pub strips: Vec<MixerStripSpec>,
}
