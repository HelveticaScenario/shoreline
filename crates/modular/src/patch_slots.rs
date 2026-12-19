//! The modules each top-level patch statement owns (its slot), control-group
//! validation, and the main thread's copy of the live patch's structure.

use std::collections::{HashMap, HashSet};

use modular_core::types::{
    ControlGroupSpec, ModuleSpec, PatchMixerSpec, PatchSlotSpec, PatchStructureSnapshot,
};

use crate::patch_mixer::validate_mixer;
use crate::validation::ValidationError;

/// Validate slot definitions and enforce strict module ownership disjointness:
/// no module ID may belong to more than one slot.
fn validate_slots(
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
fn validate_control_groups(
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

/// Main-thread shadow of the live patch's first-class structure (slots, mixer,
/// control groups). Never touched by the audio thread.
#[derive(Debug, Clone)]
pub(crate) struct PatchStructureState {
    pub(crate) slots: Vec<PatchSlotSpec>,
    pub(crate) mixer: Option<PatchMixerSpec>,
    pub(crate) control_groups: Vec<ControlGroupSpec>,
}

impl PatchStructureState {
    /// The structure a patch's `slots`, `mixer` and `control_groups` describe
    /// over its `modules`: `Ok(None)` when it describes none, and every
    /// inconsistency found when the description does not fit the modules.
    pub(crate) fn from_graph(
        slots: Option<Vec<PatchSlotSpec>>,
        mixer: Option<PatchMixerSpec>,
        control_groups: Option<Vec<ControlGroupSpec>>,
        modules: &[ModuleSpec],
    ) -> Result<Option<Self>, Vec<ValidationError>> {
        if slots.is_none() && mixer.is_none() && control_groups.is_none() {
            return Ok(None);
        }
        let module_by_id: HashMap<&str, &ModuleSpec> =
            modules.iter().map(|m| (m.id.as_str(), m)).collect();
        let mut errors = Vec::new();
        if let Some(ref slots) = slots {
            validate_slots(slots, &module_by_id, &mut errors);
        }
        if let Some(ref mixer) = mixer {
            validate_mixer(mixer, &module_by_id, &mut errors);
        }
        if let Some(ref groups) = control_groups {
            validate_control_groups(groups, slots.as_deref(), &module_by_id, &mut errors);
        }
        if !errors.is_empty() {
            return Err(errors);
        }
        Ok(Some(Self {
            slots: slots.unwrap_or_default(),
            mixer,
            control_groups: control_groups.unwrap_or_default(),
        }))
    }

    pub(crate) fn snapshot(&self) -> PatchStructureSnapshot {
        PatchStructureSnapshot {
            slots: self.slots.clone(),
            mixer: self.mixer.clone(),
            control_groups: self.control_groups.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::SlotKind;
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
                kind: SlotKind::Track,
                name: Some("bass".to_string()),
                module_ids: vec!["bass/saw_1".to_string()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            },
            PatchSlotSpec {
                id: "track:lead".to_string(),
                kind: SlotKind::Track,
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
    fn inconsistent_structure_yields_errors_and_no_structure() {
        let modules = [mod_spec("bass/saw_1", "$saw")];
        let claim = |id: &str| PatchSlotSpec {
            id: id.to_string(),
            kind: SlotKind::Track,
            name: None,
            module_ids: vec!["bass/saw_1".to_string()],
            hard_deps: vec![],
            symbolic_deps: vec![],
        };
        let errors = PatchStructureState::from_graph(
            Some(vec![claim("track:bass"), claim("track:lead")]),
            None,
            None,
            &modules,
        )
        .unwrap_err();
        assert_eq!(errors.len(), 1);
        assert!(
            PatchStructureState::from_graph(None, None, None, &modules)
                .unwrap()
                .is_none()
        );
        assert!(
            PatchStructureState::from_graph(Some(vec![claim("track:bass")]), None, None, &modules)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn validate_control_groups_rejects_duplicate_control_and_missing_slot() {
        let modules = [mod_spec("__slider_cutoff", "$signal")];
        let by_id: HashMap<&str, &ModuleSpec> =
            modules.iter().map(|m| (m.id.as_str(), m)).collect();
        let slots = vec![PatchSlotSpec {
            id: "track:bass".to_string(),
            kind: SlotKind::Track,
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
}
