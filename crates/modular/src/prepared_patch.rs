//! Patches prepared on the main thread ahead of their commit, so module
//! construction and resource preparation never hold up the swap.

use std::collections::HashMap;

use modular_core::dsp::schema;
use modular_core::patch::Patch;
use modular_core::patch::Settlement;
use modular_core::types::{
    ControlGroupSpec, ModuleIdRemap, ModuleSpec, PatchMixerSpec, PatchSlotSpec, PreviousIds,
};
use serde_json::Value;

use super::slot_routing::{PatchCommit, Wiring, behind_waiting_runs, changed_slots};
use super::{ApplyPatchError, AudioState, ModuleLiveState, ModuleStateMetas, PatchSubmission};
use crate::commands::{GraphCommand, PatchUpdate, QueuedTrigger, TransferSourceIds};
use crate::patch_edits::SettledPatch;
use crate::patch_slots::PatchStructureState;
use crate::validation::validate_patch;

/// A fully constructed, resource-prepared patch staged on the main thread,
/// ready to be committed to the audio thread in sub-millisecond time.
/// Dropping a `PreparedPatch` without committing frees everything on the main
/// thread with zero side effects on the running audio engine.
pub(crate) struct PreparedPatch {
    /// The update to send, its swap timing left for the commit to set.
    pub(crate) update: PatchUpdate,
    pub(crate) settlement: Settlement,
    /// Each module's type and params, by id, as [`SettledPatch::modules`].
    pub(crate) modules: HashMap<String, (String, Value)>,
    pub(crate) remaps: Vec<ModuleIdRemap>,
    pub(crate) structure: Option<PatchStructureState>,
    pub(crate) state_metas: ModuleStateMetas,
    pub(crate) state_live: HashMap<String, Box<dyn ModuleLiveState>>,
    pub(crate) wiring: Wiring,
}

/// When a committed patch swaps in on the audio thread.
pub(crate) struct CommitTiming {
    pub(crate) trigger: QueuedTrigger,
    /// Restart the transport as the patch swaps in (a buffer switch).
    pub(crate) reset_clock: bool,
    /// The bar the patch swaps in at: a session bar, or ROOT_CLOCK's bar
    /// position without a session clock.
    pub(crate) at_bar: Option<f64>,
}

#[cfg(test)]
impl CommitTiming {
    pub(crate) fn on(trigger: QueuedTrigger) -> Self {
        Self {
            trigger,
            reset_clock: false,
            at_bar: None,
        }
    }
}

/// The patch's structure, when it fits the modules, with each strip's mute
/// module in `modules` set to the gate its mute and solo give it, so the
/// patch's first block already plays it. Structure that does not fit leaves
/// the modules as written and the patch playing without one, so every run
/// replaces it whole and mixer clicks are refused.
pub(super) fn settle_structure(
    slots: Option<Vec<PatchSlotSpec>>,
    mixer: Option<PatchMixerSpec>,
    control_groups: Option<Vec<ControlGroupSpec>>,
    modules: &mut [ModuleSpec],
) -> Option<PatchStructureState> {
    let structure = PatchStructureState::from_graph(slots, mixer, control_groups, modules)
        .unwrap_or_else(|errors| {
            for error in errors {
                eprintln!("[patch] structure ignored: {}", error.message);
            }
            None
        })?;
    if let Some(ref mixer) = structure.mixer {
        crate::mixer_gates::set_mute_values(&crate::mixer_gates::mute_values(mixer), modules);
    }
    Some(structure)
}

impl AudioState {
    /// Validate a patch graph and prepare all modules and resources on the
    /// main thread without applying it to the audio engine yet.
    pub(crate) fn prepare_patch(
        &self,
        submission: PatchSubmission,
    ) -> std::result::Result<PreparedPatch, ApplyPatchError> {
        let schemas = schema();
        if let Err(errors) = validate_patch(&submission.graph, &schemas) {
            return Err(ApplyPatchError::validation(errors));
        }
        self.build_prepared_patch(submission)
    }

    /// Commit a previously prepared patch to the audio thread with the final
    /// quantization trigger and bar anchor, as slot updates when it changes
    /// only slots it can swap in place (see `slot_routing`). This only locks
    /// tiny metadata maps and pushes commands onto the lock-free ring buffer
    /// (sub-millisecond).
    pub(crate) fn commit_prepared_patch(
        &self,
        prepared: PreparedPatch,
        timing: CommitTiming,
    ) -> std::result::Result<PatchCommit, ApplyPatchError> {
        let CommitTiming {
            mut trigger,
            reset_clock,
            mut at_bar,
        } = timing;
        // When starting from stopped with an explicit `at_bar`,
        // `Start { at_bar }` owns waiting for a session target bar (without a
        // session the transport starts at once) while the initial patch
        // itself installs immediately.
        let start_from_stopped = if self.is_stopped() {
            let start_at_bar = at_bar.take().filter(|b| b.is_finite());
            if start_at_bar.is_some() {
                trigger = QueuedTrigger::Immediate;
            }
            Some(start_at_bar)
        } else {
            None
        };
        self.commit_prepared_patch_with_start(
            prepared,
            CommitTiming {
                trigger,
                reset_clock,
                at_bar,
            },
            start_from_stopped,
        )
    }

    fn commit_prepared_patch_with_start(
        &self,
        prepared: PreparedPatch,
        timing: CommitTiming,
        start_from_stopped: Option<Option<f64>>,
    ) -> std::result::Result<PatchCommit, ApplyPatchError> {
        let timing = {
            let mut state = self.patch_edits.lock();
            self.prune_patches(&mut state);
            // A start or a buffer switch restarts the transport, which only a
            // whole update does.
            if start_from_stopped.is_none()
                && !timing.reset_clock
                && let Some(slots) = changed_slots(
                    &state,
                    &prepared,
                    self.transport_meter.read_applied_update_id(),
                )
            {
                return Ok(self.commit_slots(&mut state, prepared, slots, timing));
            }
            behind_waiting_runs(&state, timing)
        };
        let commit = PatchCommit::whole(&timing);
        let PreparedPatch {
            mut update,
            settlement,
            modules,
            remaps,
            structure,
            state_metas,
            state_live,
            wiring,
        } = prepared;
        let CommitTiming {
            trigger,
            reset_clock,
            at_bar,
        } = timing;
        let update_id = update.update_id;
        update.reset_clock = reset_clock;
        update.at_bar = at_bar;
        let settled = SettledPatch {
            update_id,
            immediate: matches!(trigger, QueuedTrigger::Immediate) && at_bar.is_none(),
            cancel_requested: false,
            settlement,
            modules,
            remaps,
            structure,
            wiring,
        };

        // Carry over running VU levels from any current entry metering the same
        // tap so a patch update doesn't blink the display (skipped when
        // starting from stopped, which clears all VU state immediately below).
        if start_from_stopped.is_none() {
            let vu_collection = self.vu_collection.lock();
            let previous_ids = TransferSourceIds(&update.transfer_sources);
            for meter in update.vu_next.iter_mut() {
                if let Some(source_id) = previous_ids.previous(&meter.module_id)
                    && let Some(prev) = vu_collection
                        .iter()
                        .find(|p| p.module_id == source_id && p.port_name == meter.port_name)
                {
                    meter.transfer_levels_from(prev);
                }
            }
        }

        // Add-only: the audio thread must write only into pre-existing slots, so a
        // dropped module's removal is deferred until its swap lands. Promote any
        // prior applied update first (bounds slots if the editor isn't polling).
        {
            let mut states = self.module_states.lock();
            let mut meta = self.module_state_meta.lock();
            meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
            for (id, live) in state_live {
                states.entry(id).or_insert(live);
            }
            meta.pending.push((update_id, state_metas));
        }

        // If starting from stopped, clear the old audio-thread state right
        // before sending the new patch and Start command back-to-back, only
        // after module construction and resource preparation succeeded.
        if let Some(start_at_bar) = start_from_stopped {
            let _ = self.send_command(GraphCommand::ClearPatch {
                fresh_patch: Patch::new(),
            });
            {
                let mut scopes = self.scopes.lock();
                scopes.buffers.clear();
                scopes.groups.clear();
            }
            self.scope_ring_pool.lock().clear();
            self.vu_collection.lock().clear();
            self.send_command(GraphCommand::QueuedPatchUpdate {
                update: Box::new(update),
                trigger,
            })?;
            self.request_start(start_at_bar);
        } else {
            self.send_command(GraphCommand::QueuedPatchUpdate {
                update: Box::new(update),
                trigger,
            })?;
        }
        let mut state = self.patch_edits.lock();
        // Prune first so an already-applied queued patch is promoted to live
        // `patches[0]` before `push_patch` replaces any still-queued entry.
        self.prune_patches(&mut state);
        state.push_patch(settled);
        state.ledger.record_whole(update_id);
        self.prune_patches(&mut state);
        Ok(commit)
    }

    /// Build a PatchUpdate from desired graph and send to audio thread.
    /// This computes the diff using the shadow state and constructs new modules on the main thread.
    #[cfg(test)]
    pub(crate) fn apply_patch(
        &self,
        submission: PatchSubmission,
        timing: CommitTiming,
        start_from_stopped: Option<Option<f64>>,
    ) -> std::result::Result<PatchCommit, ApplyPatchError> {
        let prepared = self.build_prepared_patch(submission)?;
        self.commit_prepared_patch_with_start(prepared, timing, start_from_stopped)
    }

    /// Return the scope rings of a prepared patch that is never committed to
    /// the pool later prepares draw from.
    pub(crate) fn recycle_prepared_patch(&self, prepared: PreparedPatch) {
        self.pool_scope_rings(prepared.update);
    }
}

#[cfg(test)]
#[path = "prepared_patch_tests.rs"]
mod tests;
