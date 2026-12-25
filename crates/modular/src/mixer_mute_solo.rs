//! Mute and solo clicks on the engine: each one sets a strip's flags in every
//! patch it can still reach and rebuilds the mute modules whose gate it
//! opens or shuts, and a patch compiled or staged before the click takes it
//! on when it arrives.

use std::collections::HashMap;

use modular_core::types::{MixerStripSpec, PatchGraph, PatchMixerSpec};

use super::{AudioState, RebuiltModule};
use crate::mixer_gates::{
    MUTE_TYPE, MixerFlags, effective_strip_gates, mute_values, set_strip_flags,
};
use crate::param_edits::{ParamOp, PathKey};
use crate::patch_edits::SettledPatch;

impl AudioState {
    /// Set strip `key`'s mute and solo (each `None` left as it is) in the
    /// playing patch and in the queued patch that takes its edits, rebuilding
    /// every mute module whose gate changes. Nothing changes unless every
    /// rebuild for the playing patch succeeds. Returns the playing patch's
    /// gates, by strip key, and the rebuilt modules to send. Main thread.
    pub(crate) fn edit_mixer_mute_solo(
        &self,
        key: &str,
        mute: Option<bool>,
        solo: Option<bool>,
        sample_rate: f32,
    ) -> std::result::Result<(HashMap<String, bool>, Vec<RebuiltModule>), String> {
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
        let gates = effective_strip_gates(&live.strips);
        state.patches[0].mixer = Some(live);
        if let Some((index, mixer)) = queued {
            state.patches[index].mixer = Some(mixer);
        }
        let stamp = state.edits.next_stamp();
        state.mixer_edits.record(stamp, key, mute, solo);
        Ok((gates, rebuilt))
    }

    /// Apply to `graph`'s mixer every mute and solo click made after `stamp`,
    /// the stamp its source was read at, and forget the clicks that source
    /// already includes. Main thread.
    pub(crate) fn apply_mixer_edits(&self, graph: &mut PatchGraph, stamp: u64) {
        let mut state = self.patch_edits.lock();
        state.mixer_edits.forget_through(stamp);
        if let Some(ref mut mixer) = graph.mixer {
            state.mixer_edits.apply_newer(mixer, stamp);
        }
    }

    /// Apply to the patch of update `update_id` every mute and solo click
    /// made after `stamp`, returning the mute modules to rebuild in it. Empty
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

    /// The mixer strips of update `update_id`'s patch, with every mute and
    /// solo click it has taken. `None` when that patch has no mixer or no
    /// edit can reach it any more. Main thread.
    fn mixer_strips(&self, update_id: u64) -> Option<Vec<MixerStripSpec>> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return None;
        }
        let patch = state
            .patches
            .iter()
            .find(|patch| patch.update_id == update_id)?;
        Some(patch.mixer.as_ref()?.strips.clone())
    }

    /// Whether each strip of update `update_id`'s patch is heard, by strip
    /// key, or `None` when [`Self::mixer_strips`] is. Main thread.
    pub(crate) fn mixer_gates(&self, update_id: u64) -> Option<HashMap<String, bool>> {
        Some(effective_strip_gates(&self.mixer_strips(update_id)?))
    }

    /// The mute and solo of each strip of update `update_id`'s patch, by
    /// strip key, or `None` when [`Self::mixer_strips`] is. Main thread.
    pub(crate) fn mixer_flags(&self, update_id: u64) -> Option<HashMap<String, MixerFlags>> {
        let strips = self.mixer_strips(update_id)?;
        let flags = strips.into_iter().map(
            |MixerStripSpec {
                 key, mute, solo, ..
             }| { (key, MixerFlags { mute, solo }) },
        );
        Some(flags.collect())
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

#[cfg(test)]
#[path = "mixer_mute_solo_tests.rs"]
mod tests;
