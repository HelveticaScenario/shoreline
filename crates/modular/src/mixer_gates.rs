//! The mixer's mute and solo: which strips are heard, the value each strip's
//! `$signal` mute module holds to keep its gate open or shut, and the mute
//! and solo clicks a patch update still compiling must take on.

use std::collections::{HashMap, HashSet};

use modular_core::dsp::utils::{GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE};
use modular_core::types::{MixerStripSpec, ModuleSpec, PatchMixerSpec, StripKind};
use napi_derive::napi;

/// The module type of a strip's mute module, whose value is the strip's gate.
pub(crate) const MUTE_TYPE: &str = "$signal";

/// Whether a mixer strip is muted and whether it is soloed.
#[napi(object)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MixerFlags {
    pub mute: bool,
    pub solo: bool,
}

/// Whether each strip, by key, is heard. With no solo anywhere a strip plays
/// unless muted. Once any strip is soloed, a track or group plays if it is
/// soloed itself, or is unmuted and either plays into a soloed group or
/// carries a soloed strip, so a soloed member is heard through its group and
/// a soloed group is heard with all its members. A bus plays through every
/// solo, so a soloed track is heard with what it sends, and only its own mute
/// silences it.
pub(crate) fn effective_strip_gates(strips: &[MixerStripSpec]) -> HashMap<String, bool> {
    let by_key: HashMap<&str, &MixerStripSpec> =
        strips.iter().map(|s| (s.key.as_str(), s)).collect();
    let mut gates = HashMap::with_capacity(strips.len());

    if !strips.iter().any(|s| s.solo) {
        for s in strips {
            gates.insert(s.key.clone(), !s.mute);
        }
        return gates;
    }

    // The groups a strip plays into, innermost first, stopping at a cycle.
    let groups_around = |strip: &MixerStripSpec| -> Vec<&MixerStripSpec> {
        let mut seen: HashSet<&str> = HashSet::new();
        let mut out = Vec::new();
        let mut cur = strip.group.as_deref();
        while let Some(g) = cur {
            if !seen.insert(g) {
                break;
            }
            let Some(&parent) = by_key.get(g) else {
                break;
            };
            out.push(parent);
            cur = parent.group.as_deref();
        }
        out
    };

    let carries_solo: HashSet<&str> = strips
        .iter()
        .filter(|s| s.solo)
        .flat_map(|s| groups_around(s).into_iter().map(|g| g.key.as_str()))
        .collect();

    for s in strips {
        let open = if s.kind == StripKind::Bus {
            !s.mute
        } else {
            s.solo
                || (!s.mute
                    && (carries_solo.contains(s.key.as_str())
                        || groups_around(s).iter().any(|g| g.solo)))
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

/// Set strip `key`'s mute and solo, leaving each one that is `None` as it is.
pub(crate) fn set_strip_flags(
    mixer: &mut PatchMixerSpec,
    key: &str,
    mute: Option<bool>,
    solo: Option<bool>,
) -> Result<(), String> {
    let Some(strip) = mixer.strips.iter_mut().find(|s| s.key == key) else {
        return Err(format!("Unknown mixer strip '{key}'"));
    };
    if strip.kind == StripKind::Bus && solo == Some(true) {
        return Err(format!("Bus strip '{key}' cannot be soloed"));
    }
    if let Some(m) = mute {
        strip.mute = m;
    }
    if let Some(s) = solo {
        strip.solo = s;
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
/// patches.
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
