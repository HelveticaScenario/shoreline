//! Validation of the mixer's strips.

use std::collections::HashMap;

use modular_core::types::{MixerStripSpec, ModuleSpec, PatchMixerSpec, StripKind};

use super::ValidationError;
use crate::mixer_gates::MUTE_TYPE;

/// Check that every strip of `mixer` can be gated: its key is its own, its
/// group is a group, a bus is not soloed, and its mute module is a
/// [`MUTE_TYPE`].
pub(super) fn validate_mixer(
    mixer: &PatchMixerSpec,
    module_by_id: &HashMap<&str, &ModuleSpec>,
    errors: &mut Vec<ValidationError>,
) {
    let mut push_err = |message: String| {
        errors.push(ValidationError {
            field: "mixer".to_string(),
            message,
            location: None,
            expected_type: None,
            actual_value: None,
            module_id: None,
        });
    };

    let mut strip_by_key: HashMap<&str, &MixerStripSpec> =
        HashMap::with_capacity(mixer.strips.len());
    for strip in &mixer.strips {
        if strip_by_key.insert(strip.key.as_str(), strip).is_some() {
            push_err(format!("Duplicate mixer strip '{}'", strip.key));
        }
    }

    for strip in &mixer.strips {
        let key = &strip.key;
        let mute_id = &strip.mute_module_id;
        match module_by_id.get(mute_id.as_str()) {
            None => push_err(format!(
                "Mixer strip '{key}' references missing mute module '{mute_id}'"
            )),
            Some(m) if m.module_type != MUTE_TYPE => push_err(format!(
                "Mixer strip '{key}' mute module '{mute_id}' must be a {MUTE_TYPE}, got '{}'",
                m.module_type
            )),
            Some(_) => {}
        }
        if strip.kind == StripKind::Bus && strip.solo {
            push_err(format!("Bus strip '{key}' cannot be soloed"));
        }
        if let Some(ref group) = strip.group
            && strip_by_key
                .get(group.as_str())
                .is_none_or(|parent| parent.kind != StripKind::Group)
        {
            push_err(format!(
                "Mixer strip '{key}' plays into '{group}', which is not a group"
            ));
        }
    }
}
