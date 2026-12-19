//! First-class patch mixer validation.

use std::collections::{HashMap, HashSet};

use modular_core::types::{MixerStripSpec, ModuleSpec, PatchMixerSpec, StripKind};

use crate::track_gates::TRACK_GATE;
use crate::validation::ValidationError;

/// The module type of a strip's mute module, whose value is the strip's gate.
pub(crate) const MUTE_TYPE: &str = "$signal";

/// Validate a [`PatchMixerSpec`] against the patch's module map.
pub(crate) fn validate_mixer(
    mixer: &PatchMixerSpec,
    module_by_id: &HashMap<&str, &ModuleSpec>,
    errors: &mut Vec<ValidationError>,
) {
    let push_err =
        |errors: &mut Vec<ValidationError>, message: String, module_id: Option<String>| {
            errors.push(ValidationError {
                field: "mixer".to_string(),
                message,
                location: None,
                expected_type: None,
                actual_value: None,
                module_id,
            });
        };

    if !module_by_id.contains_key(mixer.output_module_id.as_str()) {
        push_err(
            errors,
            format!(
                "Mixer output module '{}' does not exist",
                mixer.output_module_id
            ),
            Some(mixer.output_module_id.clone()),
        );
    }

    if let Some(ref main_gain_id) = mixer.main_gain_module_id
        && !module_by_id.contains_key(main_gain_id.as_str())
    {
        push_err(
            errors,
            format!("Mixer main gain module '{}' does not exist", main_gain_id),
            Some(main_gain_id.clone()),
        );
    }

    let mut strip_by_key: HashMap<&str, &MixerStripSpec> =
        HashMap::with_capacity(mixer.strips.len());
    let mut seen_gate_ids: HashSet<&str> = HashSet::new();
    let mut seen_mute_ids: HashSet<&str> = HashSet::new();
    for strip in &mixer.strips {
        if strip.key.is_empty() {
            push_err(
                errors,
                "Mixer strip key must not be empty".to_string(),
                None,
            );
            continue;
        }
        if strip_by_key.insert(strip.key.as_str(), strip).is_some() {
            push_err(
                errors,
                format!("Duplicate mixer strip key '{}'", strip.key),
                None,
            );
        }
    }

    for strip in &mixer.strips {
        if strip.channels != 1 && strip.channels != 2 {
            push_err(
                errors,
                format!(
                    "Mixer strip '{}' channels must be 1 or 2, got {}",
                    strip.key, strip.channels
                ),
                None,
            );
        }

        if !module_by_id.contains_key(strip.tap_module_id.as_str()) {
            push_err(
                errors,
                format!(
                    "Mixer strip '{}' references missing tap module '{}'",
                    strip.key, strip.tap_module_id
                ),
                Some(strip.tap_module_id.clone()),
            );
        }

        for (label, opt_id) in [
            ("gain", &strip.gain_module_id),
            ("pan", &strip.pan_module_id),
        ] {
            if let Some(id) = opt_id
                && !module_by_id.contains_key(id.as_str())
            {
                push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' references missing {} module '{}'",
                        strip.key, label, id
                    ),
                    Some(id.clone()),
                );
            }
        }

        if let Some(ref gate_id) = strip.gate_module_id {
            if !seen_gate_ids.insert(gate_id.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Mixer gate module '{}' is shared by multiple strips",
                        gate_id
                    ),
                    Some(gate_id.clone()),
                );
            }
            match module_by_id.get(gate_id.as_str()) {
                None => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' references missing gate module '{}'",
                        strip.key, gate_id
                    ),
                    Some(gate_id.clone()),
                ),
                Some(m) if m.module_type != TRACK_GATE => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' gate module '{}' must be a {TRACK_GATE}, got '{}'",
                        strip.key, gate_id, m.module_type
                    ),
                    Some(gate_id.clone()),
                ),
                Some(_) => {}
            }
        }

        if let Some(ref mute_id) = strip.mute_module_id {
            if !seen_mute_ids.insert(mute_id.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Mixer mute module '{}' is shared by multiple strips",
                        mute_id
                    ),
                    Some(mute_id.clone()),
                );
            }
            match module_by_id.get(mute_id.as_str()) {
                None => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' references missing mute module '{}'",
                        strip.key, mute_id
                    ),
                    Some(mute_id.clone()),
                ),
                Some(m) if m.module_type != MUTE_TYPE => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' mute module '{}' must be a {MUTE_TYPE}, got '{}'",
                        strip.key, mute_id, m.module_type
                    ),
                    Some(mute_id.clone()),
                ),
                Some(_) => {}
            }
        }

        if strip.kind == StripKind::Bus {
            if strip.group.is_some() {
                push_err(
                    errors,
                    format!("Bus strip '{}' cannot belong to a group", strip.key),
                    None,
                );
            }
            if strip.solo {
                push_err(
                    errors,
                    format!("Bus strip '{}' cannot be soloed", strip.key),
                    None,
                );
            }
            if !strip.sends.is_empty() {
                push_err(
                    errors,
                    format!("Bus strip '{}' cannot have outgoing bus sends", strip.key),
                    None,
                );
            }
        }

        if let Some(ref parent_key) = strip.group {
            match strip_by_key.get(parent_key.as_str()) {
                None => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' references missing group '{}'",
                        strip.key, parent_key
                    ),
                    None,
                ),
                Some(parent) if parent.kind != StripKind::Group => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' group target '{}' is a {:?}, not a group",
                        strip.key, parent_key, parent.kind
                    ),
                    None,
                ),
                Some(_) => {
                    let mut seen: HashSet<&str> = HashSet::new();
                    seen.insert(strip.key.as_str());
                    let mut cur = Some(parent_key.as_str());
                    while let Some(g) = cur {
                        if !seen.insert(g) {
                            push_err(
                                errors,
                                format!("Mixer group cycle detected involving '{}'", strip.key),
                                None,
                            );
                            break;
                        }
                        cur = strip_by_key
                            .get(g)
                            .and_then(|parent| parent.group.as_deref());
                    }
                }
            }
        }

        let mut seen_send_buses: HashSet<&str> = HashSet::new();
        for send in &strip.sends {
            if !seen_send_buses.insert(send.bus_key.as_str()) {
                push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' has duplicate send to bus '{}'",
                        strip.key, send.bus_key
                    ),
                    None,
                );
            }
            match strip_by_key.get(send.bus_key.as_str()) {
                None => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' send references missing bus '{}'",
                        strip.key, send.bus_key
                    ),
                    None,
                ),
                Some(bus) if bus.kind != StripKind::Bus => push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' send target '{}' is a {:?}, not a bus",
                        strip.key, send.bus_key, bus.kind
                    ),
                    None,
                ),
                Some(_) => {}
            }
            if let Some(ref level_id) = send.level_module_id
                && !module_by_id.contains_key(level_id.as_str())
            {
                push_err(
                    errors,
                    format!(
                        "Mixer strip '{}' send to '{}' references missing level module '{}'",
                        strip.key, send.bus_key, level_id
                    ),
                    Some(level_id.clone()),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::types::MixerSendSpec;
    use serde_json::json;

    fn strip(
        key: &str,
        kind: StripKind,
        mute: bool,
        solo: bool,
        group: Option<&str>,
    ) -> MixerStripSpec {
        MixerStripSpec {
            key: key.to_string(),
            kind,
            base_channel: 0,
            channels: 2,
            group: group.map(ToString::to_string),
            mute,
            solo,
            tap_module_id: format!("__vuTap_{key}"),
            gate_module_id: Some(format!("__vuGate_{key}")),
            mute_module_id: Some(format!("__vuMute_{key}")),
            gain_module_id: Some(format!("__vuGain_{key}")),
            pan_module_id: None,
            sends: vec![],
        }
    }

    fn mod_spec(id: &str, module_type: &str, params: serde_json::Value) -> ModuleSpec {
        ModuleSpec {
            id: id.to_string(),
            module_type: module_type.to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        }
    }

    #[test]
    fn validate_mixer_rejects_group_cycles_and_bus_violations() {
        let mut bus = strip("verb", StripKind::Bus, false, true, Some("g1"));
        bus.sends.push(MixerSendSpec {
            bus_key: "verb".to_string(),
            level_module_id: None,
            level: 2.0,
        });
        let g1 = strip("g1", StripKind::Group, false, false, Some("g2"));
        let g2 = strip("g2", StripKind::Group, false, false, Some("g1"));

        let modules = vec![
            mod_spec("ROOT_OUTPUT", "$signal", json!({ "value": 0.0 })),
            mod_spec(
                "__vuTap_verb",
                "$gain",
                json!({ "input": 0.0, "level": 5.0 }),
            ),
            mod_spec(
                "__vuGate_verb",
                TRACK_GATE,
                json!({ "input": 0.0, "gate": 5.0 }),
            ),
            mod_spec("__vuMute_verb", "$signal", json!({ "value": 5.0 })),
            mod_spec("__vuGain_verb", "_smoothControl", json!({ "value": 5.0 })),
            mod_spec("__vuTap_g1", "$gain", json!({ "input": 0.0, "level": 5.0 })),
            mod_spec(
                "__vuGate_g1",
                TRACK_GATE,
                json!({ "input": 0.0, "gate": 5.0 }),
            ),
            mod_spec("__vuMute_g1", "$signal", json!({ "value": 5.0 })),
            mod_spec("__vuGain_g1", "_smoothControl", json!({ "value": 5.0 })),
            mod_spec("__vuTap_g2", "$gain", json!({ "input": 0.0, "level": 5.0 })),
            mod_spec(
                "__vuGate_g2",
                TRACK_GATE,
                json!({ "input": 0.0, "gate": 5.0 }),
            ),
            mod_spec("__vuMute_g2", "$signal", json!({ "value": 5.0 })),
            mod_spec("__vuGain_g2", "_smoothControl", json!({ "value": 5.0 })),
        ];
        let by_id: HashMap<&str, &ModuleSpec> =
            modules.iter().map(|m| (m.id.as_str(), m)).collect();
        let mixer = PatchMixerSpec {
            strips: vec![bus, g1, g2],
            main_gain_module_id: None,
            output_module_id: "ROOT_OUTPUT".to_string(),
        };

        let mut errors = Vec::new();
        validate_mixer(&mixer, &by_id, &mut errors);
        let joined: String = errors
            .iter()
            .map(|e| e.message.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("cannot belong to a group"), "{joined}");
        assert!(joined.contains("cannot be soloed"), "{joined}");
        assert!(
            joined.contains("cannot have outgoing bus sends"),
            "{joined}"
        );
        assert!(joined.contains("group cycle"), "{joined}");
    }
}
