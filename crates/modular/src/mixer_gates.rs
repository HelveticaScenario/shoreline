//! The mixer's mute and solo: which strips are heard, the value each sound
//! strip's `$signal` mute module holds to keep its gate open or shut, and the
//! mute and solo clicks a patch update still compiling must take on. Sound
//! and picture strips share the clicks but solo apart (see
//! [`crate::video_mixer`]).

use std::collections::{HashMap, HashSet};

use modular_core::dsp::utils::{GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE};
use modular_core::types::{MixerStripSpec, ModuleSpec, PatchMixerSpec, StripKind};

use crate::video_mixer::strip_states;

/// The module type of a strip's mute module, whose value is the strip's gate.
pub(crate) const MUTE_TYPE: &str = "$signal";

/// Whether each strip of `mixer`, by key, comes through: a sound strip is
/// heard, a picture strip shows.
pub(crate) fn open_strips(mixer: &PatchMixerSpec) -> HashMap<String, bool> {
    let mut open = effective_strip_gates(&mixer.strips);
    if let Some(ref video) = mixer.video {
        open.extend(
            strip_states(&video.strips)
                .into_iter()
                .map(|strip| (strip.key, strip.shown)),
        );
    }
    open
}

/// The groups around the strip `key`, innermost first, stopping at a cycle or
/// at a group that is not there. `parents` has the group of each strip.
pub(crate) fn groups_around<'a>(
    parents: &HashMap<&'a str, Option<&'a str>>,
    key: &str,
) -> Vec<&'a str> {
    let mut around = Vec::new();
    let mut next = parents.get(key).copied().flatten();
    while let Some(group) = next
        && !around.contains(&group)
        && let Some(&parent) = parents.get(group)
    {
        around.push(group);
        next = parent;
    }
    around
}

/// Whether each strip of sound, by key, is heard. With no solo anywhere a
/// strip plays unless muted. Once any strip is soloed, a track or group plays
/// if it is soloed itself, or is unmuted and either plays into a soloed group
/// or carries a soloed strip, so a soloed member is heard through its group
/// and a soloed group is heard with all its members. A bus plays through every
/// solo, so a soloed track is heard with what it sends, and only its own mute
/// silences it.
fn effective_strip_gates(strips: &[MixerStripSpec]) -> HashMap<String, bool> {
    let mut gates = HashMap::with_capacity(strips.len());

    if !strips.iter().any(|s| s.solo) {
        for s in strips {
            gates.insert(s.key.clone(), !s.mute);
        }
        return gates;
    }

    let parents = strips
        .iter()
        .map(|s| (s.key.as_str(), s.group.as_deref()))
        .collect();
    let soloed: HashSet<&str> = strips
        .iter()
        .filter(|s| s.solo)
        .map(|s| s.key.as_str())
        .collect();
    let carries_solo: HashSet<&str> = soloed
        .iter()
        .flat_map(|key| groups_around(&parents, key))
        .collect();

    for s in strips {
        let open = if s.kind == StripKind::Bus {
            !s.mute
        } else {
            s.solo
                || (!s.mute
                    && (carries_solo.contains(s.key.as_str())
                        || groups_around(&parents, &s.key)
                            .iter()
                            .any(|group| soloed.contains(group))))
        };
        gates.insert(s.key.clone(), open);
    }

    gates
}

/// The value a mute module holds for a gate that is `open`.
fn gate_volts(open: bool) -> f64 {
    f64::from(if open {
        GATE_HIGH_VOLTAGE
    } else {
        GATE_LOW_VOLTAGE
    })
}

/// The value each strip's mute module holds under `mixer`'s mutes and solos,
/// by module id.
pub(crate) fn mute_values(mixer: &PatchMixerSpec) -> HashMap<String, f64> {
    let gates = effective_strip_gates(&mixer.strips);
    mixer
        .strips
        .iter()
        .map(|strip| (strip.mute_module_id.clone(), gate_volts(gates[&strip.key])))
        .collect()
}

/// Set the `value` of each module in `modules` that `values` names.
pub(crate) fn set_mute_values(values: &HashMap<String, f64>, modules: &mut [ModuleSpec]) {
    for module in modules {
        if let Some(&volts) = values.get(&module.id)
            && let Some(params) = module.params.as_object_mut()
        {
            params.insert("value".to_string(), serde_json::json!(volts));
        }
    }
}

/// Set the mute and solo of strip `key`, sound or picture, leaving each one
/// that is `None` as it is.
pub(crate) fn set_strip_flags(
    mixer: &mut PatchMixerSpec,
    key: &str,
    mute: Option<bool>,
    solo: Option<bool>,
) -> Result<(), String> {
    let mut pictures = mixer.video.iter_mut().flat_map(|video| &mut video.strips);
    let (strip_mute, strip_solo) =
        if let Some(strip) = mixer.strips.iter_mut().find(|s| s.key == key) {
            if strip.kind == StripKind::Bus && solo == Some(true) {
                return Err(format!("Bus strip '{key}' cannot be soloed"));
            }
            (&mut strip.mute, &mut strip.solo)
        } else if let Some(strip) = pictures.find(|s| s.key == key) {
            (&mut strip.mute, &mut strip.solo)
        } else {
            return Err(format!("Unknown mixer strip '{key}'"));
        };
    if let Some(m) = mute {
        *strip_mute = m;
    }
    if let Some(s) = solo {
        *strip_solo = s;
    }
    Ok(())
}

/// One mute or solo click on a strip.
#[derive(Clone)]
struct FlagEdit {
    stamp: u64,
    key: String,
    mute: Option<bool>,
    solo: Option<bool>,
}

/// The mute and solo clicks that a patch update stamped earlier (see
/// [`crate::param_edits`]) takes on when it arrives, since its source was
/// read before them. Strips are matched by key, which a track keeps across
/// patches, also when it turns from sound into a picture or back.
#[derive(Default)]
pub(crate) struct MixerFlagEdits {
    edits: Vec<FlagEdit>,
}

impl MixerFlagEdits {
    /// Store a click on strip `key` under `stamp`, taken from the counter
    /// patch updates share.
    pub(crate) fn record(&mut self, stamp: u64, key: &str, mute: Option<bool>, solo: Option<bool>) {
        self.edits.push(FlagEdit {
            stamp,
            key: key.to_string(),
            mute,
            solo,
        });
    }

    /// Forget clicks stamped at or before `stamp`, whose source a patch
    /// stamped `stamp` already includes.
    pub(crate) fn forget_through(&mut self, stamp: u64) {
        self.edits.retain(|edit| edit.stamp > stamp);
    }

    /// Apply to `mixer`, in order, every click stamped after `stamp`. A click
    /// on a strip `mixer` lacks, or that it cannot take, changes nothing.
    pub(crate) fn apply_newer(&self, mixer: &mut PatchMixerSpec, stamp: u64) {
        for edit in self.edits.iter().filter(|edit| edit.stamp > stamp) {
            let _ = set_strip_flags(mixer, &edit.key, edit.mute, edit.solo);
        }
    }
}

#[cfg(test)]
#[path = "mixer_gates_tests.rs"]
mod tests;
