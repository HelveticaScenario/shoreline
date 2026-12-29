//! Live moves of a video track's blend and levels, and of the main opacity:
//! which ones a patch can take, and the ones a patch update still compiling
//! must take on. Mutes and solos are clicks (see [`crate::mixer_gates`]).

use modular_core::types::{PatchMixerSpec, VideoBlend, VideoLevels, VideoMixerSpec};
use napi_derive::napi;

/// The controls one move sets. What is left out, `levels` as a whole or any
/// one of them, stays as it is.
#[derive(Debug, Clone, Default, PartialEq)]
#[napi(object)]
pub struct VideoStripEdit {
    pub blend: Option<VideoBlend>,
    /// Each a finite number. The renderer holds it in its range.
    pub levels: Option<VideoLevels>,
}

/// One control of a strip, set to a value. A level goes by its name in
/// [`VideoLevels::named`].
#[derive(Debug, Clone, Copy, PartialEq)]
enum Control {
    Blend(VideoBlend),
    Level(&'static str, f64),
}

impl Control {
    /// Whether `other` sets the same control, to any value.
    fn is_same_as(self, other: Self) -> bool {
        match (self, other) {
            (Self::Blend(_), Self::Blend(_)) => true,
            (Self::Level(name, _), Self::Level(other, _)) => name == other,
            _ => false,
        }
    }
}

impl VideoStripEdit {
    fn controls(&self) -> impl Iterator<Item = Control> {
        let levels = self.levels.iter().flat_map(VideoLevels::named);
        self.blend.map(Control::Blend).into_iter().chain(
            levels.filter_map(|(name, level)| level.map(|value| Control::Level(name, value))),
        )
    }

    /// `video` with this edit made to strip `key`, or to the main opacity
    /// when `key` is `None`. An error when any part of it cannot be made.
    pub(crate) fn applied(
        &self,
        video: &VideoMixerSpec,
        key: Option<&str>,
    ) -> Result<VideoMixerSpec, String> {
        let mut edited = video.clone();
        for control in self.controls() {
            set_control(&mut edited, key, control)?;
        }
        Ok(edited)
    }

    /// Make to `video` each part of this edit that it can take.
    pub(crate) fn apply_where_possible(&self, video: &mut VideoMixerSpec, key: Option<&str>) {
        for control in self.controls() {
            let _ = set_control(video, key, control);
        }
    }
}

/// Set `control` of strip `key`, or of the main output when `key` is `None`,
/// which has only an opacity. A level that a signal or a slider sets cannot
/// be moved.
fn set_control(
    video: &mut VideoMixerSpec,
    key: Option<&str>,
    control: Control,
) -> Result<(), String> {
    let owner = key.map_or("The main video output".to_string(), |key| {
        format!("Video track '{key}'")
    });
    let strip = match key {
        Some(key) => Some(
            video
                .strips
                .iter_mut()
                .find(|strip| strip.key == key)
                .ok_or_else(|| format!("Unknown video track '{key}'"))?,
        ),
        None => None,
    };
    let (name, value) = match control {
        Control::Level(name, value) => (name, value),
        Control::Blend(blend) => {
            let strip = strip.ok_or_else(|| format!("{owner} has no blend"))?;
            strip.blend = blend;
            return Ok(());
        }
    };
    let level = match strip {
        Some(strip) => {
            let mut levels = strip.levels.named_mut().into_iter();
            levels
                .find(|(level, _)| *level == name)
                .map(|(_, level)| level)
        }
        None => (name == "opacity").then_some(&mut video.main_opacity),
    }
    .ok_or_else(|| format!("{owner} has no {name}"))?;
    if !value.is_finite() {
        return Err(format!(
            "{owner} cannot take {name} {value}, which is not a finite number"
        ));
    }
    if level.is_none() {
        return Err(format!(
            "{owner} has its {name} set by a signal or a slider"
        ));
    }
    *level = Some(value);
    Ok(())
}

/// One control of a strip, or of the main output for a `None` key, as it was
/// last moved.
struct MovedControl {
    stamp: u64,
    key: Option<String>,
    control: Control,
}

/// The moves that a patch update stamped earlier (see [`crate::param_edits`])
/// takes on when it arrives, since its source was read before them. It holds
/// one entry for each control moved, however long the drag.
#[derive(Default)]
pub(crate) struct VideoStripEdits {
    moved: Vec<MovedControl>,
}

impl VideoStripEdits {
    /// Store `edit` to strip `key` under `stamp`, taken from the counter
    /// patch updates share. It replaces earlier moves of the same controls.
    pub(crate) fn record(&mut self, stamp: u64, key: Option<&str>, edit: &VideoStripEdit) {
        for control in edit.controls() {
            self.moved.retain(|earlier| {
                earlier.key.as_deref() != key || !earlier.control.is_same_as(control)
            });
            self.moved.push(MovedControl {
                stamp,
                key: key.map(ToString::to_string),
                control,
            });
        }
    }

    /// Forget moves stamped at or before `stamp`, whose source a patch
    /// stamped `stamp` already includes.
    pub(crate) fn forget_through(&mut self, stamp: u64) {
        self.moved.retain(|moved| moved.stamp > stamp);
    }

    /// Make to the pictures of `mixer` every move stamped after `stamp` that
    /// they can take.
    pub(crate) fn apply_newer(&self, mixer: &mut PatchMixerSpec, stamp: u64) {
        let Some(ref mut video) = mixer.video else {
            return;
        };
        for moved in self.moved.iter().filter(|moved| moved.stamp > stamp) {
            let _ = set_control(video, moved.key.as_deref(), moved.control);
        }
    }
}

#[cfg(test)]
#[path = "video_mixer_edits_tests.rs"]
mod tests;
