//! Validation of the mixer's strips.

use std::collections::{HashMap, HashSet};

use modular_core::types::{MixerStripSpec, ModuleSpec, PatchMixerSpec, StripKind, VideoLevels};

use super::ValidationError;
use crate::mixer_gates::MUTE_TYPE;

/// The most video tracks one patch can have.
const MAX_VIDEO_STRIPS: usize = 64;

/// The highest number a picture can have.
const MAX_PICTURE: u32 = 15;

/// The first of `levels` that is not a finite number, by name.
fn unusable_level(levels: &VideoLevels) -> Option<(&'static str, f64)> {
    levels
        .named()
        .into_iter()
        .find_map(|(name, level)| level.filter(|v| !v.is_finite()).map(|v| (name, v)))
}

/// Check that every strip of `mixer` can be muted by its key, which no other
/// strip, sound or picture, may share. A sound strip must also have a
/// [`MUTE_TYPE`] as its mute module and a group as its group, and a bus
/// cannot be soloed. There are at most [`MAX_VIDEO_STRIPS`] picture strips, each
/// in a picture numbered up to [`MAX_PICTURE`], and in a group of pictures if in
/// any. Each level of theirs, and the main opacity, is a finite number when it
/// is one.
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

    let video_strips = mixer
        .video
        .as_ref()
        .map_or(&[][..], |video| &video.strips[..]);
    if video_strips.len() > MAX_VIDEO_STRIPS {
        push_err(format!(
            "A patch can have at most {MAX_VIDEO_STRIPS} video tracks, but this one has {}",
            video_strips.len()
        ));
    }

    for strip in video_strips {
        if let Some((name, level)) = unusable_level(&strip.levels) {
            push_err(format!(
                "Video track '{}' has {name} {level}, which is not a finite number",
                strip.key
            ));
        }
        if strip.picture > MAX_PICTURE {
            push_err(format!(
                "Video track '{}' plays into picture {}, but pictures are numbered 0 to {MAX_PICTURE}",
                strip.key, strip.picture
            ));
        }
        if let Some(ref group) = strip.group
            && !video_strips
                .iter()
                .any(|parent| parent.key == *group && parent.is_group)
        {
            push_err(format!(
                "Video track '{}' plays into '{group}', which is not a group",
                strip.key
            ));
        }
    }

    if let Some(opacity) = mixer.video.as_ref().and_then(|video| video.main_opacity)
        && !opacity.is_finite()
    {
        push_err(format!(
            "The main opacity of the video is {opacity}, which is not a finite number"
        ));
    }

    let mut keys: HashSet<&str> = HashSet::new();
    for key in mixer
        .strips
        .iter()
        .map(|strip| &strip.key)
        .chain(video_strips.iter().map(|strip| &strip.key))
    {
        if !keys.insert(key) {
            push_err(format!("Duplicate mixer strip '{key}'"));
        }
    }

    let strip_by_key: HashMap<&str, &MixerStripSpec> = mixer
        .strips
        .iter()
        .map(|strip| (strip.key.as_str(), strip))
        .collect();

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
