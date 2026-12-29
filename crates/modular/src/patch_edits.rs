//! Main-thread bookkeeping for single-module param edits.
//!
//! An edited module is rebuilt from the params of each patch the edit can
//! still reach: the patch that is playing (or that an update applying at once
//! is about to play), and the newest patch waiting for a bar or beat. This
//! keeps those patches, with every edit made since they were built, and the
//! edits that a patch update still compiling applies again when it arrives
//! (see [`crate::param_edits`]).

use std::collections::HashMap;

use modular_core::patch::Settlement;
use modular_core::types::{ModuleIdRemap, PatchMixerSpec};
use serde_json::Value;

use crate::audio::RebuiltModule;
use crate::param_edits::{ParamEdits, ParamOp, applied, successor};

/// What a single-module edit needs from a patch already sent to the engine:
/// how it settled connections and bounds, its modules' params and its id
/// renames.
pub(crate) struct SettledPatch {
    pub(crate) update_id: u64,
    /// The patch applies at once rather than at a bar or a beat.
    pub(crate) immediate: bool,
    /// A cancel was sent for this queued patch, so no edit sent after the
    /// cancel reaches it.
    pub(crate) cancel_requested: bool,
    /// The patch comes from another buffer than the one it replaces, so an
    /// edit made while that one plays is not its own, whatever ids they share.
    pub(crate) switches_buffer: bool,
    pub(crate) settlement: Settlement,
    /// Each module's type and params, by id: as the patch built them, with
    /// every edit since applied.
    pub(crate) modules: HashMap<String, (String, Value)>,
    /// Id renames from the patch that was playing when this one was compiled
    /// to this patch's ids.
    pub(crate) remaps: Vec<ModuleIdRemap>,
    /// This patch's mixer, with every click and move since applied.
    pub(crate) mixer: Option<PatchMixerSpec>,
}

impl SettledPatch {
    /// Module `id`'s params in this patch with `ops` applied, together with
    /// the id string this patch stores for it. `None` when the patch has no
    /// module of `module_type` at `id`, or when `ops` change nothing in it.
    pub(crate) fn edited(
        &self,
        id: &str,
        module_type: &str,
        ops: &[ParamOp],
    ) -> Option<(&String, Value)> {
        let (id, (patch_type, params)) = self.modules.get_key_value(id)?;
        if patch_type != module_type {
            return None;
        }
        Some((id, applied(params, ops)?))
    }
}

/// The mixer of the patch that a stop or a new engine ended, whose strips the
/// interface still shows.
pub(crate) struct StoppedMixer {
    pub(crate) update_id: u64,
    pub(crate) mixer: PatchMixerSpec,
}

/// The patches an edit can still reach, and the stored edits. Main thread
/// only.
#[derive(Default)]
pub(crate) struct PatchEditState {
    /// Oldest first. After [`PatchEditState::prune`], the first is the patch
    /// an edit sent now reaches first, and the stored edits are keyed by
    /// module id in it.
    pub(crate) patches: Vec<SettledPatch>,
    /// Kept from a stop until another patch takes over.
    pub(crate) stopped: Option<StoppedMixer>,
    pub(crate) edits: ParamEdits,
    /// Mute and solo clicks, stamped from `edits`' counter.
    pub(crate) mixer_edits: crate::mixer_gates::MixerFlagEdits,
    /// Moves of the video tracks' blends and levels and of the main opacity,
    /// stamped from `edits`' counter.
    pub(crate) video_edits: crate::video_mixer_edits::VideoStripEdits,
}

impl PatchEditState {
    /// Drop the patches an edit can no longer reach: the queued patch
    /// `cancelled`, and every patch older than the one a module sent now
    /// would be swapped into. That patch becomes `patches[0]`. The command
    /// queue delivers a module after every update sent before it, so the
    /// module goes into the newest patch that applies at once, or else into
    /// the last one applied (update `applied` or earlier). A patch waiting
    /// for a bar or beat has not taken over yet. Stored edits are re-keyed to
    /// the ids of the new `patches[0]`. Returns false when no patch has taken
    /// over yet.
    pub(crate) fn prune(&mut self, applied: u64, cancelled: u64) -> bool {
        if cancelled > 0 {
            self.patches.retain(|patch| patch.update_id != cancelled);
        }
        let current = self
            .patches
            .iter()
            .rposition(|patch| patch.immediate || patch.update_id <= applied);
        if let Some(current) = current {
            self.stopped = None;
            if current > 0 {
                self.patches.drain(..current);
                self.edits.follow(&self.patches[0].remaps);
            }
            // Once a patch has taken over as `patches[0]`, it is live (no
            // longer waiting in the single queued slot), so a subsequent
            // queued `push_patch` must never pop it.
            self.patches[0].immediate = true;
            true
        } else {
            false
        }
    }

    /// Record a newly submitted patch. The audio thread holds at most one
    /// queued update slot, so a new queued patch supersedes any previous queued
    /// entry instead of leaving ghost entries behind.
    pub(crate) fn push_patch(&mut self, settled: SettledPatch) {
        if !settled.immediate {
            while self.patches.last().is_some_and(|p| !p.immediate) {
                self.patches.pop();
            }
        }
        self.patches.push(settled);
    }

    /// Drop every patch, since a stop lets no edit reach them, and keep the
    /// mixer of the one that played. `has_playing` is what `prune` returned.
    pub(crate) fn stop(&mut self, has_playing: bool) {
        let playing = self.patches.drain(..).next().filter(|_| has_playing);
        if let Some(SettledPatch {
            update_id, mixer, ..
        }) = playing
        {
            self.stopped = mixer.map(|mixer| StoppedMixer { update_id, mixer });
        }
    }

    /// Mark every queued patch as cancelled, so no edit sent from now on
    /// reaches it. Call after `prune`.
    pub(crate) fn cancel_queued(&mut self) {
        for patch in self.patches.iter_mut().skip(1) {
            patch.cancel_requested = true;
        }
    }

    /// The newest queued patch, when an edit to the playing one reaches it too:
    /// it is not being cancelled and comes from the same buffer. Call after
    /// `prune` returned true.
    pub(crate) fn queued_index(&self) -> Option<usize> {
        let index = self.patches.len().checked_sub(1).filter(|&i| i > 0)?;
        let patch = &self.patches[index];
        (!patch.cancel_requested && !patch.switches_buffer).then_some(index)
    }

    /// The index of update `update_id`'s patch, when it takes on the edits
    /// made while it compiled.
    pub(crate) fn replay_index(&self, update_id: u64) -> Option<usize> {
        self.patches.iter().position(|patch| {
            patch.update_id == update_id && !patch.cancel_requested && !patch.switches_buffer
        })
    }

    /// The patches an edit to module `id` (an id in `patches[0]`) is rebuilt
    /// for, each with the id the module has there and whether the patch is
    /// queued: `patches[0]`, and the queued patch that takes its edits, unless
    /// it gave the module's id to another module. Call after `prune` returned
    /// true.
    pub(crate) fn targets<'a>(
        &'a self,
        id: &'a str,
    ) -> impl Iterator<Item = (&'a SettledPatch, &'a str, bool)> {
        let queued = self
            .queued_index()
            .map(|index| &self.patches[index])
            .and_then(|patch| Some((patch, successor(&patch.remaps, id)?, true)));
        self.patches
            .first()
            .map(|patch| (patch, id, false))
            .into_iter()
            .chain(queued)
    }

    /// Store in each patch the params its module in `rebuilt` was built from.
    /// Call only once every target built, so an edit that fails changes no
    /// patch.
    pub(crate) fn commit(&mut self, rebuilt: &[RebuiltModule]) {
        for edited in rebuilt {
            if let Some(patch) = self
                .patches
                .iter_mut()
                .find(|patch| patch.update_id == edited.update_id)
                && let Some((_, params)) = patch.modules.get_mut(&edited.id)
            {
                params.clone_from(&edited.params);
            }
        }
    }

    /// The current params, edits included, of each of `ids` in `patches[0]`.
    /// Ids with no module there are left out. Call after `prune` returned
    /// true.
    pub(crate) fn module_params(&self, ids: &[String]) -> HashMap<String, Value> {
        let Some(patch) = self.patches.first() else {
            return HashMap::new();
        };
        ids.iter()
            .filter_map(|id| {
                let (_, params) = patch.modules.get(id)?;
                Some((id.clone(), params.clone()))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::param_edits::tests::remap;
    use serde_json::json;

    fn patch(update_id: u64, immediate: bool, ids: &[&str]) -> SettledPatch {
        SettledPatch {
            update_id,
            immediate,
            cancel_requested: false,
            switches_buffer: false,
            settlement: Settlement::default(),
            modules: ids
                .iter()
                .map(|id| (id.to_string(), ("$signal".into(), json!({ "value": 1.0 }))))
                .collect(),
            remaps: Vec::new(),
            mixer: None,
        }
    }

    fn update_ids(state: &PatchEditState) -> Vec<u64> {
        state.patches.iter().map(|patch| patch.update_id).collect()
    }

    fn target_ids<'a>(state: &'a PatchEditState, id: &'a str) -> Vec<(u64, &'a str)> {
        state
            .targets(id)
            .map(|(patch, id, _)| (patch.update_id, id))
            .collect()
    }

    #[test]
    fn patches_older_than_the_one_taking_edits_are_dropped() {
        let mut state = PatchEditState::default();
        for update_id in 1..=5 {
            state.patches.push(patch(update_id, true, &[]));
        }
        state.patches.push(patch(6, false, &[]));
        assert!(state.prune(0, 0));
        assert_eq!(update_ids(&state), [5, 6]);
    }

    #[test]
    fn no_patch_takes_an_edit_before_one_has_taken_over() {
        let mut state = PatchEditState::default();
        assert!(!state.prune(0, 0));
        state.patches.push(patch(1, false, &["a"]));
        assert!(!state.prune(0, 0));
        assert!(state.prune(1, 0));
    }

    #[test]
    fn a_cancelled_queued_patch_takes_no_edit_and_is_dropped() {
        let mut state = PatchEditState::default();
        state.patches.push(patch(1, true, &["a"]));
        state.patches.push(patch(2, false, &["a"]));
        assert!(state.prune(1, 0));
        assert_eq!(target_ids(&state, "a"), [(1, "a"), (2, "a")]);
        state.cancel_queued();
        assert_eq!(target_ids(&state, "a"), [(1, "a")]);
        assert!(state.prune(1, 2));
        assert_eq!(update_ids(&state), [1]);
    }

    #[test]
    fn an_edit_reaches_a_queued_patch_under_the_id_it_gives_the_module() {
        let mut state = PatchEditState::default();
        state.patches.push(patch(1, true, &["a", "b"]));
        let mut queued = patch(2, false, &["b", "c"]);
        queued.remaps = vec![remap("a", "c")];
        state.patches.push(queued);
        assert!(state.prune(1, 0));
        assert_eq!(target_ids(&state, "a"), [(1, "a"), (2, "c")]);
        assert_eq!(target_ids(&state, "b"), [(1, "b"), (2, "b")]);
    }

    #[test]
    fn an_edit_never_reaches_a_queued_patch_of_another_buffer() {
        let mut state = PatchEditState::default();
        state.push_patch(patch(1, true, &["a"]));
        let mut other = patch(2, false, &["a"]);
        other.switches_buffer = true;
        state.push_patch(other);
        assert!(state.prune(1, 0));
        assert_eq!(target_ids(&state, "a"), [(1, "a")]);
        assert_eq!(state.replay_index(2), None);
        // Once it plays, its controls are the ones being edited.
        assert!(state.prune(2, 0));
        assert_eq!(target_ids(&state, "a"), [(2, "a")]);
    }

    #[test]
    fn consecutive_quantized_updates_keep_live_patch_when_pushing_next_queued() {
        let mut state = PatchEditState::default();
        state.push_patch(patch(1, true, &["a"]));
        state.prune(1, 0);
        // Queue P2, then P2 applies on the audio thread.
        state.push_patch(patch(2, false, &["a"]));
        assert!(state.prune(2, 0));
        assert_eq!(update_ids(&state), [2]);
        // Pushing P3 (queued) must keep live P2 and append P3.
        state.push_patch(patch(3, false, &["a"]));
        assert!(state.prune(2, 0));
        assert_eq!(update_ids(&state), [2, 3]);
        assert_eq!(target_ids(&state, "a"), [(2, "a"), (3, "a")]);
        // Pushing P4 (queued) before P3 applies replaces P3, still keeping live P2.
        state.push_patch(patch(4, false, &["a"]));
        assert!(state.prune(2, 0));
        assert_eq!(update_ids(&state), [2, 4]);
    }
}
