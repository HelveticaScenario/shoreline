//! First-class `.sl2` slot ownership, control-group validation, and main-thread
//! live patch structure state.

use std::collections::{HashMap, HashSet};

use modular_core::types::{
    ControlGroupSpec, ModuleSpec, PatchMixerSpec, PatchSlotSpec, PatchStructureSnapshot,
};

use crate::patch_mixer::effective_strip_gates;
use crate::validation::ValidationError;

const VALID_SLOT_KINDS: [&str; 7] = [
    "const",
    "statement",
    "track",
    "group",
    "bus",
    "globalSetting",
    "globalCall",
];

/// Validate slot definitions and enforce strict module ownership disjointness:
/// no module ID may belong to more than one slot.
pub(crate) fn validate_slots(
    slots: &[PatchSlotSpec],
    module_by_id: &HashMap<&str, &ModuleSpec>,
    errors: &mut Vec<ValidationError>,
) {
    let push_err =
        |errors: &mut Vec<ValidationError>, message: String, module_id: Option<String>| {
            errors.push(ValidationError {
                field: "slots".to_string(),
                message,
                location: None,
                expected_type: None,
                actual_value: None,
                module_id,
            });
        };

    let mut slot_ids: HashSet<&str> = HashSet::with_capacity(slots.len());
    for slot in slots {
        if slot.id.is_empty() {
            push_err(errors, "Slot id must not be empty".to_string(), None);
            continue;
        }
        if !slot_ids.insert(slot.id.as_str()) {
            push_err(errors, format!("Duplicate slot id '{}'", slot.id), None);
        }
        if !VALID_SLOT_KINDS.contains(&slot.kind.as_str()) {
            push_err(
                errors,
                format!("Slot '{}' has invalid kind '{}'", slot.id, slot.kind),
                None,
            );
        }
    }

    let mut module_owner: HashMap<&str, &str> = HashMap::new();
    for slot in slots {
        for mod_id in &slot.module_ids {
            if !module_by_id.contains_key(mod_id.as_str()) {
                push_err(
                    errors,
                    format!("Slot '{}' references missing module '{}'", slot.id, mod_id),
                    Some(mod_id.clone()),
                );
            }
            if let Some(&prev_owner) = module_owner.get(mod_id.as_str()) {
                let message = if prev_owner == slot.id.as_str() {
                    format!(
                        "Module '{}' is listed more than once in slot '{}'",
                        mod_id, slot.id
                    )
                } else {
                    format!(
                        "Module '{}' is claimed by both slot '{}' and slot '{}'",
                        mod_id, prev_owner, slot.id
                    )
                };
                push_err(errors, message, Some(mod_id.clone()));
            } else {
                module_owner.insert(mod_id.as_str(), slot.id.as_str());
            }
        }

        for dep in &slot.hard_deps {
            if dep == &slot.id {
                push_err(
                    errors,
                    format!("Slot '{}' cannot hard_dep on itself", slot.id),
                    None,
                );
            } else if !slot_ids.contains(dep.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Slot '{}' hard_dep references unknown slot '{}'",
                        slot.id, dep
                    ),
                    None,
                );
            }
        }

        for dep in &slot.symbolic_deps {
            if dep == &slot.id {
                push_err(
                    errors,
                    format!("Slot '{}' cannot symbolic_dep on itself", slot.id),
                    None,
                );
            } else if !slot_ids.contains(dep.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Slot '{}' symbolic_dep references unknown slot '{}'",
                        slot.id, dep
                    ),
                    None,
                );
            }
        }
    }
}

/// Validate [`ControlGroupSpec`] declarations against patch modules and slots.
pub(crate) fn validate_control_groups(
    groups: &[ControlGroupSpec],
    slots: Option<&[PatchSlotSpec]>,
    module_by_id: &HashMap<&str, &ModuleSpec>,
    errors: &mut Vec<ValidationError>,
) {
    let push_err =
        |errors: &mut Vec<ValidationError>, message: String, module_id: Option<String>| {
            errors.push(ValidationError {
                field: "controlGroups".to_string(),
                message,
                location: None,
                expected_type: None,
                actual_value: None,
                module_id,
            });
        };

    let slot_ids: Option<HashSet<&str>> =
        slots.map(|s| s.iter().map(|slot| slot.id.as_str()).collect());
    let mut control_owner: HashMap<&str, String> = HashMap::new();
    let mut seen_paths: HashSet<&[String]> = HashSet::new();

    for group in groups {
        let label = group.path.join("/");
        if group.path.is_empty() {
            push_err(
                errors,
                "Control group path must not be empty".to_string(),
                None,
            );
        } else if !seen_paths.insert(group.path.as_slice()) {
            push_err(
                errors,
                format!("Duplicate control group path '{}'", label),
                None,
            );
        }

        if let (Some(known_slots), Some(slot_id)) = (&slot_ids, &group.slot_id)
            && !known_slots.contains(slot_id.as_str())
        {
            push_err(
                errors,
                format!(
                    "Control group '{}' references unknown slot '{}'",
                    label, slot_id
                ),
                None,
            );
        }

        for mod_id in &group.control_module_ids {
            if !module_by_id.contains_key(mod_id.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Control group '{}' references missing control module '{}'",
                        label, mod_id
                    ),
                    Some(mod_id.clone()),
                );
            }
            if let Some(prev) = control_owner.get(mod_id.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Control module '{}' belongs to both group '{}' and group '{}'",
                        mod_id, prev, label
                    ),
                    Some(mod_id.clone()),
                );
            } else {
                control_owner.insert(mod_id.as_str(), label.clone());
            }
        }
    }
}

/// Result of updating a mixer strip's mute/solo flags.
pub(crate) struct MixerMuteSoloUpdate {
    pub(crate) gates: HashMap<String, bool>,
    pub(crate) mute_module_updates: Vec<(String, f64)>,
}

/// Main-thread shadow of the live patch's first-class structure (slots, mixer,
/// control groups). Never touched by the audio thread.
#[derive(Debug, Clone)]
pub(crate) struct PatchStructureState {
    pub(crate) slots: Vec<PatchSlotSpec>,
    pub(crate) mixer: Option<PatchMixerSpec>,
    pub(crate) control_groups: Vec<ControlGroupSpec>,
}

impl PatchStructureState {
    pub(crate) fn from_graph(
        slots: Option<Vec<PatchSlotSpec>>,
        mixer: Option<PatchMixerSpec>,
        control_groups: Option<Vec<ControlGroupSpec>>,
    ) -> Option<Self> {
        if slots.is_none() && mixer.is_none() && control_groups.is_none() {
            return None;
        }
        Some(Self {
            slots: slots.unwrap_or_default(),
            mixer,
            control_groups: control_groups.unwrap_or_default(),
        })
    }

    pub(crate) fn snapshot(&self) -> PatchStructureSnapshot {
        PatchStructureSnapshot {
            slots: self.slots.clone(),
            mixer: self.mixer.clone(),
            control_groups: self.control_groups.clone(),
        }
    }

    /// Update a strip's mute/solo flags in the live mixer state, returning the
    /// full effective gate map plus `(mute_module_id, new_volts)` pairs for every
    /// strip whose effective gate changed.
    pub(crate) fn set_mixer_mute_solo(
        &mut self,
        key: &str,
        mute: Option<bool>,
        solo: Option<bool>,
    ) -> Result<MixerMuteSoloUpdate, String> {
        let Some(ref mut mixer) = self.mixer else {
            return Err("No active patch mixer".to_string());
        };
        let before = effective_strip_gates(&mixer.strips);
        let Some(strip) = mixer.strips.iter_mut().find(|s| s.key == key) else {
            return Err(format!("Unknown mixer strip '{key}'"));
        };
        if strip.kind == "bus" && solo == Some(true) {
            return Err(format!("Bus strip '{key}' cannot be soloed"));
        }
        if let Some(m) = mute {
            strip.mute = m;
        }
        if let Some(s) = solo {
            strip.solo = s;
        }
        let after = effective_strip_gates(&mixer.strips);
        let mut mute_module_updates = Vec::new();
        for strip in &mixer.strips {
            let prev = before.get(&strip.key).copied().unwrap_or(true);
            let next = after.get(&strip.key).copied().unwrap_or(true);
            if prev != next
                && let Some(ref mute_id) = strip.mute_module_id
            {
                mute_module_updates.push((mute_id.clone(), if next { 5.0 } else { 0.0 }));
            }
        }
        Ok(MixerMuteSoloUpdate {
            gates: after,
            mute_module_updates,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::MixerStripSpec;
    use serde_json::json;

    fn mod_spec(id: &str, module_type: &str) -> ModuleSpec {
        ModuleSpec {
            id: id.to_string(),
            module_type: module_type.to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({}),
        }
    }

    #[test]
    fn validate_slots_rejects_split_module_ownership() {
        let modules = [
            mod_spec("bass/saw_1", "$saw"),
            mod_spec("lead/sine_1", "$sine"),
        ];
        let by_id: HashMap<&str, &ModuleSpec> =
            modules.iter().map(|m| (m.id.as_str(), m)).collect();
        let slots = vec![
            PatchSlotSpec {
                id: "track:bass".to_string(),
                kind: "track".to_string(),
                name: Some("bass".to_string()),
                module_ids: vec!["bass/saw_1".to_string()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            },
            PatchSlotSpec {
                id: "track:lead".to_string(),
                kind: "track".to_string(),
                name: Some("lead".to_string()),
                module_ids: vec!["bass/saw_1".to_string(), "lead/sine_1".to_string()],
                hard_deps: vec!["const:missing".to_string()],
                symbolic_deps: vec![],
            },
        ];

        let mut errors = Vec::new();
        validate_slots(&slots, &by_id, &mut errors);
        assert_eq!(errors.len(), 2);
        assert!(
            errors[0]
                .message
                .contains("claimed by both slot 'track:bass' and slot 'track:lead'")
        );
        assert_eq!(errors[0].module_id.as_deref(), Some("bass/saw_1"));
        assert!(errors[1].message.contains("unknown slot 'const:missing'"));
    }

    #[test]
    fn validate_control_groups_rejects_duplicate_control_and_missing_slot() {
        let modules = [mod_spec("__slider_cutoff", "$signal")];
        let by_id: HashMap<&str, &ModuleSpec> =
            modules.iter().map(|m| (m.id.as_str(), m)).collect();
        let slots = vec![PatchSlotSpec {
            id: "track:bass".to_string(),
            kind: "track".to_string(),
            name: Some("bass".to_string()),
            module_ids: vec![],
            hard_deps: vec![],
            symbolic_deps: vec![],
        }];
        let groups = vec![
            ControlGroupSpec {
                path: vec!["bass".to_string()],
                slot_id: Some("track:bass".to_string()),
                control_module_ids: vec!["__slider_cutoff".to_string()],
            },
            ControlGroupSpec {
                path: vec!["lead".to_string()],
                slot_id: Some("track:lead".to_string()),
                control_module_ids: vec!["__slider_cutoff".to_string()],
            },
        ];

        let mut errors = Vec::new();
        validate_control_groups(&groups, Some(&slots), &by_id, &mut errors);
        assert_eq!(errors.len(), 2);
        assert!(errors[0].message.contains("unknown slot 'track:lead'"));
        assert!(errors[1].message.contains("belongs to both group"));
    }

    #[test]
    fn set_mixer_mute_solo_returns_changed_mute_module_voltages() {
        let strip = |key: &str| MixerStripSpec {
            key: key.to_string(),
            kind: "track".to_string(),
            base_channel: 0,
            channels: 2,
            group: None,
            mute: false,
            solo: false,
            tap_module_id: format!("__vuTap_{key}"),
            gate_module_id: Some(format!("__vuGate_{key}")),
            mute_module_id: Some(format!("__vuMute_{key}")),
            gain_module_id: None,
            pan_module_id: None,
            sends: vec![],
        };
        let mut state = PatchStructureState::from_graph(
            None,
            Some(PatchMixerSpec {
                strips: vec![strip("bass"), strip("lead")],
                main_gain_module_id: None,
                output_module_id: "ROOT_OUTPUT".to_string(),
            }),
            None,
        )
        .unwrap();

        let update = state.set_mixer_mute_solo("bass", None, Some(true)).unwrap();
        assert!(update.gates["bass"]);
        assert!(!update.gates["lead"]);
        assert_eq!(
            update.mute_module_updates,
            vec![("__vuMute_lead".to_string(), 0.0)]
        );
    }
}
