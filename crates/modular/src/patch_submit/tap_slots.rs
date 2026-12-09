//! Keeps each signal a patch reads into video on the same `_videoTap` slot
//! from one patch update to the next, so its samples carry on unbroken through
//! the update. A patch may number its taps however it likes; they are moved
//! onto the slots their signals have in the patch playing, and new signals
//! onto free slots.

use std::collections::{HashMap, HashSet};

use modular_core::dsp::utilities::video_tap::MAX_VIDEO_TAPS;
use modular_core::types::PatchGraph;
use napi_derive::napi;
use serde_json::Value;

const TAP_MODULE: &str = "_videoTap";

/// Where one tap of a submitted patch was placed.
#[napi(object)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TapPlacement {
    /// The slot the submitted patch gave the tap.
    pub requested_slot: u32,
    /// The slot it plays on.
    pub slot: u32,
    /// True when the slot carries on the same signal from the patch it
    /// replaces, whose samples stay valid; false for a slot newly given to it.
    pub carried: bool,
}

/// The tap's signal as a comparable key, with module ids passed through `rename`.
fn signal_key(input: Option<&Value>, rename: &impl Fn(&str) -> Option<String>) -> String {
    fn renamed(value: &Value, rename: &impl Fn(&str) -> Option<String>) -> Value {
        match value {
            Value::Array(items) => Value::Array(items.iter().map(|v| renamed(v, rename)).collect()),
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(k, v)| {
                        let v = match (k.as_str(), v.as_str()) {
                            ("module", Some(id)) => {
                                rename(id).map_or_else(|| v.clone(), Value::String)
                            }
                            _ => renamed(v, rename),
                        };
                        (k.clone(), v)
                    })
                    .collect(),
            ),
            other => other.clone(),
        }
    }
    input.map_or_else(String::new, |v| renamed(v, rename).to_string())
}

fn slot_of(params: &Value) -> Option<u32> {
    params.get("slot")?.as_f64().map(|s| s as u32)
}

fn taps(patch: &PatchGraph) -> impl Iterator<Item = &Value> {
    patch
        .modules
        .iter()
        .filter(|m| m.module_type == TAP_MODULE)
        .map(|m| &m.params)
}

/// Moves the taps of `patch` onto the slots their signals have in `playing`,
/// and new signals onto free slots. `remap` maps each id of `playing` that is
/// carried over under a new id to that id.
pub(crate) fn place_taps(
    patch: &mut PatchGraph,
    playing: Option<&PatchGraph>,
    remap: &HashMap<String, String>,
) -> Vec<TapPlacement> {
    let rename = |id: &str| remap.get(id).cloned();
    let keep = |_: &str| None;

    let mut previous: HashMap<String, u32> = HashMap::new();
    let mut occupied: HashSet<u32> = HashSet::new();
    for params in playing.into_iter().flat_map(taps) {
        if let Some(slot) = slot_of(params) {
            previous.insert(signal_key(params.get("input"), &rename), slot);
            occupied.insert(slot);
        }
    }

    let mut placements: Vec<Option<TapPlacement>> = Vec::new();
    let mut taken: HashSet<u32> = HashSet::new();
    for params in taps(patch) {
        let requested_slot = slot_of(params).unwrap_or(0);
        let carried = previous
            .get(&signal_key(params.get("input"), &keep))
            .copied()
            .filter(|slot| !taken.contains(slot));
        placements.push(carried.map(|slot| {
            taken.insert(slot);
            TapPlacement {
                requested_slot,
                slot,
                carried: true,
            }
        }));
    }

    // A new signal takes a slot no signal of the playing patch had where one
    // is free, so the slot's old samples are never mistaken for it.
    let mut free: Vec<u32> = (0..MAX_VIDEO_TAPS as u32)
        .filter(|s| !taken.contains(s))
        .collect();
    free.sort_by_key(|s| (occupied.contains(s), *s));
    let mut free = free.into_iter();

    let tap_modules = patch
        .modules
        .iter_mut()
        .filter(|m| m.module_type == TAP_MODULE);
    let mut placed = Vec::with_capacity(placements.len());
    for (module, placement) in tap_modules.zip(placements) {
        let requested_slot = slot_of(&module.params).unwrap_or(0);
        let placement = placement.unwrap_or_else(|| TapPlacement {
            requested_slot,
            // Past the slot count, validation rejects the patch whatever slot it has.
            slot: free.next().unwrap_or(requested_slot),
            carried: false,
        });
        if let Some(params) = module.params.as_object_mut() {
            params.insert("slot".to_string(), Value::from(placement.slot));
        }
        placed.push(placement);
    }
    placed
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::ModuleSpec;
    use serde_json::json;

    /// A patch whose taps read `sources` (module ids) on slots 0, 1, ...
    fn patch_of(sources: &[&str]) -> PatchGraph {
        PatchGraph {
            modules: sources
                .iter()
                .enumerate()
                .map(|(slot, module)| ModuleSpec {
                    id: format!("_videoTap-{slot}"),
                    module_type: TAP_MODULE.to_string(),
                    id_is_explicit: None,
                    skip_state_transfer: None,
                    params: json!({
                        "input": { "lane": 0, "module": module, "port": "output", "type": "cable" },
                        "slot": slot,
                    }),
                })
                .collect(),
            module_id_remaps: None,
            scopes: vec![],
            vu_meters: vec![],
        }
    }

    fn slots(patch: &PatchGraph) -> Vec<u32> {
        taps(patch).map(|p| slot_of(p).unwrap()).collect()
    }

    fn place(patch: &mut PatchGraph, playing: Option<&PatchGraph>) -> Vec<TapPlacement> {
        place_taps(patch, playing, &HashMap::new())
    }

    #[test]
    fn keeps_a_signal_on_its_slot_when_numbered_differently() {
        let mut first = patch_of(&["a", "b"]);
        place(&mut first, None);
        let mut second = patch_of(&["b", "a"]);
        let placed = place(&mut second, Some(&first));
        assert_eq!(slots(&second), vec![1, 0]);
        assert!(placed.iter().all(|p| p.carried));
        assert_eq!(
            placed.iter().map(|p| p.requested_slot).collect::<Vec<_>>(),
            vec![0, 1]
        );
    }

    #[test]
    fn puts_a_new_signal_on_a_slot_the_playing_patch_left_unused() {
        let mut first = patch_of(&["a", "b"]);
        place(&mut first, None);
        let mut second = patch_of(&["a", "c"]);
        let placed = place(&mut second, Some(&first));
        assert_eq!(slots(&second), vec![0, 2]);
        assert!(placed[0].carried);
        assert!(!placed[1].carried);
    }

    #[test]
    fn follows_a_module_carried_over_under_a_new_id() {
        let mut first = patch_of(&["sine-1"]);
        place(&mut first, None);
        let mut second = patch_of(&["sine-2"]);
        let remap = HashMap::from([("sine-1".to_string(), "sine-2".to_string())]);
        let placed = place_taps(&mut second, Some(&first), &remap);
        assert_eq!(slots(&second), vec![0]);
        assert!(placed[0].carried);
    }

    #[test]
    fn nothing_is_carried_when_nothing_is_playing() {
        let mut patch = patch_of(&["a", "b"]);
        let placed = place(&mut patch, None);
        assert_eq!(slots(&patch), vec![0, 1]);
        assert!(placed.iter().all(|p| !p.carried));
    }

    #[test]
    fn two_taps_of_one_signal_do_not_share_a_slot() {
        let mut first = patch_of(&["a"]);
        place(&mut first, None);
        let mut second = patch_of(&["a", "a"]);
        let placed = place(&mut second, Some(&first));
        assert_eq!(slots(&second), vec![0, 1]);
        assert!(placed[0].carried);
        assert!(!placed[1].carried);
    }
}
