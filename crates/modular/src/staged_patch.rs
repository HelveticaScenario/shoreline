//! Two-phase patch commits: a patch is prepared and staged first, then
//! committed onto the audio thread when its time comes.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use napi::Result;
use napi::bindgen_prelude::{AsyncTask, Task};
use napi_derive::napi;
use parking_lot::Mutex;

use crate::audio::{self, AudioState, PatchSubmission};
use crate::commands::QueuedTrigger;
use crate::{PatchUpdateResult, Synthesizer};
use modular_core::PatchGraph;

pub(crate) struct StagedPatch {
    update_id: u64,
    sample_rate: u32,
    /// The edit stamp when the patch took its params: edits stamped later
    /// are rebuilt into it when it commits.
    edit_stamp: u64,
    prepared: audio::PreparedPatch,
    midi_devices: std::collections::HashSet<String>,
    wants_all_midi: bool,
}

pub struct PreparePatchTask {
    state: Arc<AudioState>,
    staged_patch: Arc<Mutex<Option<StagedPatch>>>,
    staged_prepare_gen: Arc<AtomicU64>,
    expected_gen: u64,
    submission: Option<PatchSubmission>,
    update_id: u64,
    sample_rate: u32,
    edit_stamp: u64,
    midi_devices: std::collections::HashSet<String>,
    wants_all_midi: bool,
}

impl Task for PreparePatchTask {
    type Output = PatchUpdateResult;
    type JsValue = PatchUpdateResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let Some(submission) = self.submission.take() else {
            return Ok(PatchUpdateResult {
                errors: vec![],
                update_id: self.update_id as f64,
                commit: None,
            });
        };
        if self.staged_prepare_gen.load(Ordering::Acquire) != self.expected_gen {
            return Ok(PatchUpdateResult {
                errors: vec![],
                update_id: self.update_id as f64,
                commit: None,
            });
        }
        match self.state.prepare_patch(submission) {
            Ok(prepared) => {
                let mut slot = self.staged_patch.lock();
                if self.staged_prepare_gen.load(Ordering::Acquire) == self.expected_gen {
                    *slot = Some(StagedPatch {
                        update_id: self.update_id,
                        sample_rate: self.sample_rate,
                        edit_stamp: self.edit_stamp,
                        prepared,
                        midi_devices: std::mem::take(&mut self.midi_devices),
                        wants_all_midi: self.wants_all_midi,
                    });
                } else {
                    drop(slot);
                    self.state.recycle_prepared_patch(prepared);
                }
                Ok(PatchUpdateResult {
                    errors: vec![],
                    update_id: self.update_id as f64,
                    commit: None,
                })
            }
            Err(err) => Ok(PatchUpdateResult {
                errors: vec![err],
                update_id: self.update_id as f64,
                commit: None,
            }),
        }
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
impl Synthesizer {
    pub(crate) fn clear_staged_patch(&self) {
        self.staged_prepare_gen.fetch_add(1, Ordering::AcqRel);
        let staged = self.staged_patch.lock().take();
        if let Some(staged) = staged {
            self.state.recycle_prepared_patch(staged.prepared);
        }
    }

    /// Phase 1 of 2-phase session patch commit (off-thread): validates,
    /// constructs modules, and runs `prepare_resources` (FFT mipmaps,
    /// convolution IRs) on a background worker thread so the Electron main
    /// process event loop and network keepalives stay responsive.
    #[napi(ts_return_type = "Promise<PatchUpdateResult>")]
    pub fn prepare_patch_async(
        &mut self,
        patch: PatchGraph,
        stamp: f64,
    ) -> AsyncTask<PreparePatchTask> {
        self.clear_staged_patch();
        let expected_gen = self.staged_prepare_gen.load(Ordering::Acquire);
        // `build_prepared_patch` drains deferred audio-thread garbage on the
        // worker thread so dropping large previous patch resources never stalls
        // the Electron main thread.

        let submission = self.submission(patch, stamp);
        let update_id = submission.update_id;
        self.preparing_update_id = update_id;
        let (midi_devices, wants_all_midi) = Self::wanted_midi_devices(&submission.graph);

        AsyncTask::new(PreparePatchTask {
            state: Arc::clone(&self.state),
            staged_patch: Arc::clone(&self.staged_patch),
            staged_prepare_gen: Arc::clone(&self.staged_prepare_gen),
            expected_gen,
            submission: Some(submission),
            update_id,
            sample_rate: self.streams.sample_rate,
            edit_stamp: self.state.edit_stamp(),
            midi_devices,
            wants_all_midi,
        })
    }

    /// Phase 2 of 2-phase session patch commit: install the previously staged
    /// patch matching `update_id` onto the audio thread. Returns how it was
    /// committed, or `null` if no matching staged patch is available (e.g.
    /// superseded, discarded, or sample rate changed), in which case the
    /// caller should fall back to `update_patch`.
    #[napi]
    pub fn commit_prepared_patch(
        &mut self,
        update_id: f64,
        trigger: Option<QueuedTrigger>,
        reset_clock: Option<bool>,
        at_bar: Option<f64>,
    ) -> Result<Option<audio::PatchCommit>> {
        let target_id = update_id as u64;
        let staged = {
            let mut guard = self.staged_patch.lock();
            if guard.as_ref().is_some_and(|s| {
                s.update_id == target_id && s.sample_rate == self.streams.sample_rate
            }) {
                guard.take()
            } else {
                None
            }
        };
        let Some(staged) = staged else {
            return Ok(None);
        };
        let timing = self.normalize_commit_timing(trigger, reset_clock, at_bar);

        self.midi_manager.sync_devices(
            &staged.midi_devices,
            staged.wants_all_midi,
            staged.update_id,
        );
        self.midi_manager
            .prune_disconnects(self.state.transport_meter.read_applied_update_id());

        let commit = self
            .state
            .commit_prepared_patch(staged.prepared, timing)
            .map_err(|e| napi::Error::from_reason(e.message))?;
        // Edits made while the patch waited reached only the patches already
        // sent, so they are rebuilt into this one too.
        for (module_type, rebuilt) in self.state.replay_edits_since(
            staged.update_id,
            staged.edit_stamp,
            self.streams.sample_rate as f32,
        ) {
            self.send_rebuilt(&module_type, vec![rebuilt]);
        }
        for rebuilt in self.state.replay_mixer_edits_since(
            staged.update_id,
            staged.edit_stamp,
            self.streams.sample_rate as f32,
        ) {
            self.state
                .send_module_update(rebuilt.id, rebuilt.module, rebuilt.update_id);
        }
        Ok(Some(commit))
    }

    /// Drop the patch `prepare_patch_async` staged or is still preparing
    /// (only when it prepares `update_id`, if given) without touching the
    /// running audio engine.
    #[napi]
    pub fn discard_prepared_patch(&mut self, update_id: Option<f64>) {
        if update_id.is_none_or(|id| id as u64 == self.preparing_update_id) {
            self.clear_staged_patch();
        }
    }
}
