//! Patches prepared on the main thread ahead of their commit, so module
//! construction and resource preparation never hold up the swap.

use std::collections::HashMap;

use modular_core::dsp::schema;
use modular_core::patch::Patch;
use modular_core::types::{
    ControlGroupSpec, ModuleSpec, PatchMixerSpec, PatchSlotSpec, PreviousIds,
};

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
    pub(crate) update: PatchUpdate,
    pub(crate) settled: SettledPatch,
    pub(crate) state_metas: ModuleStateMetas,
    pub(crate) state_live: HashMap<String, Box<dyn ModuleLiveState>>,
}

/// Set each strip's mute module in `modules` to the gate its mute and solo
/// give it, so the patch's first block already plays it, and return the
/// patch's structure. Structure that does not fit the modules leaves the
/// patch playing without one, so slot updates and mixer edits fall back to
/// full patch updates.
pub(super) fn settle_structure(
    slots: Option<Vec<PatchSlotSpec>>,
    mixer: Option<PatchMixerSpec>,
    control_groups: Option<Vec<ControlGroupSpec>>,
    modules: &mut [ModuleSpec],
) -> Option<PatchStructureState> {
    if let Some(ref mixer) = mixer {
        crate::mixer_gates::set_mute_values(&crate::mixer_gates::mute_values(mixer), modules);
    }
    PatchStructureState::from_graph(slots, mixer, control_groups, modules).unwrap_or_else(
        |errors| {
            for error in errors {
                eprintln!("[patch] structure ignored: {}", error.message);
            }
            None
        },
    )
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
    /// quantization trigger and bar anchor. This only locks tiny metadata maps
    /// and pushes commands onto the lock-free ring buffer (sub-millisecond).
    pub(crate) fn commit_prepared_patch(
        &self,
        prepared: PreparedPatch,
        mut trigger: QueuedTrigger,
        reset_clock: bool,
        mut at_bar: Option<f64>,
    ) -> std::result::Result<(), ApplyPatchError> {
        // When starting from stopped with an explicit session `at_bar`,
        // `Start { at_bar }` owns waiting for the target bar while the initial
        // patch itself installs immediately.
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
            trigger,
            reset_clock,
            at_bar,
            start_from_stopped,
        )
    }

    fn commit_prepared_patch_with_start(
        &self,
        prepared: PreparedPatch,
        trigger: QueuedTrigger,
        reset_clock: bool,
        at_bar: Option<f64>,
        start_from_stopped: Option<Option<f64>>,
    ) -> std::result::Result<(), ApplyPatchError> {
        let PreparedPatch {
            mut update,
            mut settled,
            state_metas,
            state_live,
        } = prepared;
        let update_id = update.update_id;
        update.reset_clock = reset_clock;
        update.at_bar = at_bar;
        settled.immediate = matches!(trigger, QueuedTrigger::Immediate) && at_bar.is_none();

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
        self.prune_patches(&mut state);
        Ok(())
    }

    /// Build a PatchUpdate from desired graph and send to audio thread.
    /// This computes the diff using the shadow state and constructs new modules on the main thread.
    #[cfg(test)]
    pub(crate) fn apply_patch(
        &self,
        mut submission: PatchSubmission,
        start_from_stopped: Option<Option<f64>>,
    ) -> std::result::Result<(), ApplyPatchError> {
        let trigger = std::mem::replace(&mut submission.trigger, QueuedTrigger::Immediate);
        let reset_clock = submission.reset_clock;
        let at_bar = submission.at_bar;
        let prepared = self.build_prepared_patch(submission)?;
        self.commit_prepared_patch_with_start(
            prepared,
            trigger,
            reset_clock,
            at_bar,
            start_from_stopped,
        )
    }
}

#[cfg(test)]
#[path = "prepared_patch_tests.rs"]
mod tests;
