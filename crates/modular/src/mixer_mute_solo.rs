//! Live mixer edits on the engine. A mute or solo click sets a strip's flags
//! in every patch it can still reach and rebuilds the mute modules whose gate
//! it opens or shuts. A move of a video track's blend or levels, or of the main
//! opacity, sets it in the same patches and rebuilds nothing, since no module
//! plays a picture. A patch compiled or staged before an edit takes it on when
//! it arrives.

use std::collections::HashMap;

use modular_core::types::{PatchGraph, PatchMixerSpec};

use super::{AudioState, RebuiltModule};
use crate::mixer_gates::{MUTE_TYPE, mute_values, open_strips, set_strip_flags};
use crate::param_edits::{ParamOp, PathKey};
use crate::patch_edits::{PatchEditState, SettledPatch};
use crate::video_mixer::{MixerClick, VideoMixState};
use crate::video_mixer_edits::VideoStripEdit;

impl AudioState {
    /// Set strip `key`'s mute and solo (each `None` left as it is) in the
    /// playing patch and in the queued patch that takes its edits, rebuilding
    /// every mute module whose gate changes. Nothing changes unless every
    /// rebuild for the playing patch succeeds. Returns what the click leaves
    /// playing and the rebuilt modules to send. Main thread.
    pub(crate) fn edit_mixer_mute_solo(
        &self,
        key: &str,
        mute: Option<bool>,
        solo: Option<bool>,
        sample_rate: f32,
    ) -> std::result::Result<(MixerClick, Vec<RebuiltModule>), String> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return Err("No active patch mixer".to_string());
        }
        let Some(mut live) = state.patches[0].mixer.clone() else {
            return Err("No active patch mixer".to_string());
        };
        set_strip_flags(&mut live, key, mute, solo)?;
        let mut rebuilt = Vec::new();
        self.rebuild_mutes(&state.patches[0], &live, false, sample_rate, &mut rebuilt)?;

        let queued = state.queued_index().and_then(|index| {
            let mut mixer = state.patches[index].mixer.clone()?;
            set_strip_flags(&mut mixer, key, mute, solo).ok()?;
            Some((index, mixer))
        });
        if let Some((index, ref mixer)) = queued {
            self.rebuild_mutes(
                &state.patches[index],
                mixer,
                true,
                sample_rate,
                &mut rebuilt,
            )?;
        }

        state.commit(&rebuilt);
        let gates = open_strips(&live);
        state.patches[0].mixer = Some(live);
        if let Some((index, mixer)) = queued {
            state.patches[index].mixer = Some(mixer);
        }
        let stamp = state.edits.next_stamp();
        state.mixer_edits.record(stamp, key, mute, solo);
        let video = reachable_video_states(&state);
        Ok((MixerClick { gates, video }, rebuilt))
    }

    /// Set strip `key`'s mute and solo (each `None` left as it is) in the
    /// mixer of the stopped patch of update `update_id`. Returns whether each
    /// of its strips would then be heard or shown, by key, or `None`
    /// when the last stop ended another patch, one has taken over since or it
    /// cannot take the click. No update takes the click on. Main thread.
    pub(crate) fn edit_stopped_mute_solo(
        &self,
        update_id: u64,
        key: &str,
        mute: Option<bool>,
        solo: Option<bool>,
    ) -> Option<HashMap<String, bool>> {
        let mut state = self.patch_edits.lock();
        self.prune_patches(&mut state);
        let stopped = state
            .stopped
            .as_mut()
            .filter(|stopped| stopped.update_id == update_id)?;
        set_strip_flags(&mut stopped.mixer, key, mute, solo).ok()?;
        Some(open_strips(&stopped.mixer))
    }

    /// Make `edit` to video track `key`, or to the main opacity when `key` is
    /// `None`, in the playing patch. The queued patch that takes its edits
    /// gets each part that it can take. An error, which changes nothing, when
    /// the playing patch cannot take all of it. Returns the pictures of both
    /// patches, the playing one first. Main thread.
    pub(crate) fn edit_video_strip(
        &self,
        key: Option<&str>,
        edit: &VideoStripEdit,
    ) -> std::result::Result<Vec<VideoMixState>, String> {
        let mut state = self.patch_edits.lock();
        let playing = self.prune_patches(&mut state);
        let Some(video) = playing
            .then(|| state.patches[0].mixer.as_mut()?.video.as_mut())
            .flatten()
        else {
            return Err("No video track is playing".to_string());
        };
        *video = edit.applied(video, key)?;
        if let Some(index) = state.queued_index()
            && let Some(ref mut mixer) = state.patches[index].mixer
            && let Some(ref mut video) = mixer.video
        {
            edit.apply_where_possible(video, key);
        }
        let stamp = state.edits.next_stamp();
        state.video_edits.record(stamp, key, edit);
        Ok(reachable_video_states(&state))
    }

    /// Apply to `graph`'s mixer every click and move made after `stamp`, the
    /// stamp its source was read at, and forget the ones that source already
    /// includes. Main thread.
    pub(crate) fn apply_mixer_edits(&self, graph: &mut PatchGraph, stamp: u64) {
        let mut state = self.patch_edits.lock();
        state.mixer_edits.forget_through(stamp);
        state.video_edits.forget_through(stamp);
        if let Some(ref mut mixer) = graph.mixer {
            state.mixer_edits.apply_newer(mixer, stamp);
            state.video_edits.apply_newer(mixer, stamp);
        }
    }

    /// Apply to the patch of update `update_id` every click and move made
    /// after `stamp`, returning the mute modules to rebuild in it. Empty
    /// once that patch can no longer take an edit. Main thread.
    pub(crate) fn replay_mixer_edits_since(
        &self,
        update_id: u64,
        stamp: u64,
        sample_rate: f32,
    ) -> Vec<RebuiltModule> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return Vec::new();
        }
        let Some(index) = state.replay_index(update_id) else {
            return Vec::new();
        };
        let Some(mut mixer) = state.patches[index].mixer.clone() else {
            return Vec::new();
        };
        state.mixer_edits.apply_newer(&mut mixer, stamp);
        state.video_edits.apply_newer(&mut mixer, stamp);
        // The pictures need no module, so they take the edits even when a
        // mute module cannot be rebuilt.
        if let Some(ref mut current) = state.patches[index].mixer {
            current.video.clone_from(&mixer.video);
        }
        let mut rebuilt = Vec::new();
        if self
            .rebuild_mutes(
                &state.patches[index],
                &mixer,
                index > 0,
                sample_rate,
                &mut rebuilt,
            )
            .is_err()
        {
            return Vec::new();
        }
        state.commit(&rebuilt);
        state.patches[index].mixer = Some(mixer);
        rebuilt
    }

    /// The mixer of update `update_id`'s patch, with every click and move it
    /// has taken. A patch still waiting for its bar or beat answers
    /// too, even when none has taken over yet and so no edit reaches it.
    /// `None` when that patch has no mixer or has been replaced, cancelled or
    /// stopped. Main thread.
    pub(crate) fn mixer_spec(&self, update_id: u64) -> Option<PatchMixerSpec> {
        self.read_update(update_id, |patch| patch.mixer.clone())
    }

    /// Whether each strip of update `update_id`'s patch is heard or shown, by
    /// strip key, or `None` when [`Self::mixer_spec`] is. Main thread.
    pub(crate) fn mixer_gates(&self, update_id: u64) -> Option<HashMap<String, bool>> {
        self.read_update(update_id, |patch| patch.mixer.as_ref().map(open_strips))
    }

    /// The state of the video tracks of update `update_id`'s patch, or `None`
    /// when it has none or [`Self::mixer_spec`] is `None`. Main thread.
    pub(crate) fn video_mix(&self, update_id: u64) -> Option<VideoMixState> {
        self.read_update(update_id, video_state)
    }

    /// What `read` finds in the patch of update `update_id`, whether it plays
    /// or still waits for its bar or beat.
    fn read_update<T>(
        &self,
        update_id: u64,
        read: impl FnOnce(&SettledPatch) -> Option<T>,
    ) -> Option<T> {
        let mut state = self.patch_edits.lock();
        self.prune_patches(&mut state);
        state
            .patches
            .iter()
            .find(|patch| patch.update_id == update_id)
            .and_then(read)
    }

    /// Rebuild, in `patch`, each mute module whose value differs from the one
    /// `mixer`'s gates give it. A failed rebuild is an error for the playing
    /// patch and skipped for a `queued` one, which keeps the module it has.
    fn rebuild_mutes(
        &self,
        patch: &SettledPatch,
        mixer: &PatchMixerSpec,
        queued: bool,
        sample_rate: f32,
        rebuilt: &mut Vec<RebuiltModule>,
    ) -> std::result::Result<(), String> {
        let constructors = modular_core::dsp::get_constructors();
        let constructor = constructors
            .get(MUTE_TYPE)
            .ok_or_else(|| format!("Unknown module type: {MUTE_TYPE}"))?;
        for (id, volts) in mute_values(mixer) {
            if patch
                .modules
                .get(&id)
                .is_some_and(|(_, params)| params["value"].as_f64() == Some(volts))
            {
                continue;
            }
            let ops = [ParamOp::Set {
                path: vec![PathKey::Key("value".to_string())],
                value: serde_json::json!(volts),
            }];
            rebuilt.extend(self.rebuild_in(
                constructor,
                (patch, &id, queued),
                MUTE_TYPE,
                &ops,
                sample_rate,
            )?);
        }
        Ok(())
    }
}

/// The state of the video tracks of each patch in `state` that an edit made now
/// reaches and that has any, the playing one first.
fn reachable_video_states(state: &PatchEditState) -> Vec<VideoMixState> {
    std::iter::once(0)
        .chain(state.queued_index())
        .filter_map(|index| video_state(&state.patches[index]))
        .collect()
}

/// The state of `patch`'s video tracks, or `None` when it has none.
fn video_state(patch: &SettledPatch) -> Option<VideoMixState> {
    let video = patch.mixer.as_ref()?.video.as_ref()?;
    Some(VideoMixState::new(patch.update_id, video))
}

#[cfg(test)]
#[path = "mixer_mute_solo_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "mixer_video_clicks_tests.rs"]
mod video_tests;

#[cfg(test)]
#[path = "mixer_video_moves_tests.rs"]
mod video_move_tests;
