//! Mute and solo clicks on the engine: each one sets a strip's flags in every
//! patch it can still reach and rebuilds the mute modules whose gate it
//! opens or shuts, and a patch compiled or staged before the click takes it
//! on when it arrives.

use std::collections::HashMap;

use modular_core::types::{PatchGraph, PatchMixerSpec};

use super::{AudioState, RebuiltModule};
use crate::mixer_gates::{effective_strip_gates, mute_values, set_strip_flags};
use crate::param_edits::{ParamOp, PathKey};
use crate::patch_edits::SettledPatch;

const MUTE_TYPE: &str = "$signal";

impl AudioState {
    /// Set strip `key`'s mute and solo (each `None` left as it is) in the
    /// playing patch and in any queued patch not being cancelled, rebuilding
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
        let Some(mut live) = mixer_of(&state.patches[0]) else {
            return Err("No active patch mixer".to_string());
        };
        set_strip_flags(&mut live, key, mute, solo)?;
        let mut rebuilt = Vec::new();
        self.rebuild_mutes(&state.patches[0], &live, false, sample_rate, &mut rebuilt)?;

        let queued_index = state.patches.len() - 1;
        let queued = (queued_index > 0 && !state.patches[queued_index].cancel_requested)
            .then(|| mixer_of(&state.patches[queued_index]))
            .flatten()
            .and_then(|mut mixer| {
                set_strip_flags(&mut mixer, key, mute, solo).ok()?;
                Some(mixer)
            });
        if let Some(ref mixer) = queued {
            self.rebuild_mutes(
                &state.patches[queued_index],
                mixer,
                true,
                sample_rate,
                &mut rebuilt,
            )?;
        }

        state.commit(&rebuilt);
        let gates = effective_strip_gates(&live.strips);
        set_mixer(&mut state.patches[0], live);
        if let Some(mixer) = queued {
            set_mixer(&mut state.patches[queued_index], mixer);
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
        let Some(index) = state
            .patches
            .iter()
            .position(|patch| patch.update_id == update_id && !patch.cancel_requested)
        else {
            return Vec::new();
        };
        let Some(mut mixer) = mixer_of(&state.patches[index]) else {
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
        set_mixer(&mut state.patches[index], mixer);
        rebuilt
    }

    /// Whether each strip of update `update_id`'s patch is heard, by strip
    /// key. `None` when that patch has no mixer or no edit can reach it any
    /// more. Main thread.
    pub(crate) fn mixer_gates(&self, update_id: u64) -> Option<HashMap<String, bool>> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return None;
        }
        let patch = state
            .patches
            .iter()
            .find(|patch| patch.update_id == update_id)?;
        let mixer = patch.structure.as_ref()?.mixer.as_ref()?;
        Some(effective_strip_gates(&mixer.strips))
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
            let Some((target_id, (module_type, params))) = patch.modules.get_key_value(&id) else {
                continue;
            };
            if module_type != MUTE_TYPE || params["value"].as_f64() == Some(volts) {
                continue;
            }
            let ops = [ParamOp::Set {
                path: vec![PathKey::Key("value".to_string())],
                value: serde_json::json!(volts),
            }];
            let Some((_, params)) = patch.edited(target_id, MUTE_TYPE, &ops) else {
                continue;
            };
            let module = match self.build_rebuilt(
                constructor,
                &patch.settlement,
                target_id,
                MUTE_TYPE,
                params.clone(),
                sample_rate,
            ) {
                Ok(module) => module,
                Err(_) if queued => continue,
                Err(e) => return Err(e),
            };
            patch.settlement.settle_rebuilt(target_id, module.as_ref());
            rebuilt.push(RebuiltModule {
                id: target_id.clone(),
                module,
                update_id: patch.update_id,
                queued,
                params,
            });
        }
        Ok(())
    }
}

fn mixer_of(patch: &SettledPatch) -> Option<PatchMixerSpec> {
    patch.structure.as_ref()?.mixer.clone()
}

fn set_mixer(patch: &mut SettledPatch, mixer: PatchMixerSpec) {
    if let Some(ref mut structure) = patch.structure {
        structure.mixer = Some(mixer);
    }
}

#[cfg(test)]
#[path = "mixer_mute_solo_tests.rs"]
mod tests;
