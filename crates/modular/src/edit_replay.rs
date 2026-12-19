//! Parameter edits replayed into a patch whose source was read before them.

use super::{AudioState, RebuiltModule};

impl AudioState {
    /// The edit stamp last taken: edits made from now on are stamped after it.
    pub(crate) fn edit_stamp(&self) -> u64 {
        self.patch_edits.lock().edits.stamp()
    }

    /// Rebuild, in the patch of update `update_id`, each module an edit
    /// stamped after `stamp` changes, paired with its type. A module that
    /// cannot take the edit keeps what the patch built. Empty once that patch
    /// can no longer take an edit. Main thread.
    pub(crate) fn replay_edits_since(
        &self,
        update_id: u64,
        stamp: u64,
        sample_rate: f32,
    ) -> Vec<(String, RebuiltModule)> {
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
        let constructors = modular_core::dsp::get_constructors();
        let patch = &state.patches[index];
        let mut types = Vec::new();
        let mut rebuilt = Vec::new();
        for (id, module_type, ops) in state.edits.newer_than(stamp) {
            // Stored edits are keyed by id in `patches[0]`.
            let id = if index == 0 {
                Some(id)
            } else {
                crate::param_edits::successor(&patch.remaps, id)
            };
            let Some(((target_id, params), constructor)) = id
                .and_then(|id| patch.edited(id, module_type, &ops))
                .zip(constructors.get(module_type))
            else {
                continue;
            };
            let Ok(module) = self.build_rebuilt(
                constructor,
                &patch.settlement,
                target_id,
                module_type,
                params.clone(),
                sample_rate,
            ) else {
                continue;
            };
            patch.settlement.settle_rebuilt(target_id, module.as_ref());
            types.push(module_type.to_string());
            rebuilt.push(RebuiltModule {
                id: target_id.clone(),
                module,
                update_id,
                queued: index > 0,
                params,
            });
        }
        state.commit(&rebuilt);
        types.into_iter().zip(rebuilt).collect()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use modular_core::types::PatchGraph;

    use super::super::tests::{create_test_audio_state, module_spec};
    use super::super::*;

    #[test]
    fn an_edit_made_while_a_patch_is_staged_reaches_it_on_commit() {
        let state = create_test_audio_state();
        let submission = |update_id: u64| PatchSubmission {
            graph: PatchGraph {
                modules: vec![
                    module_spec("sig", "$signal", serde_json::json!({ "value": 1.0 })),
                    module_spec(
                        "ROOT_OUTPUT",
                        "$signal",
                        serde_json::json!({ "value": 0.0 }),
                    ),
                ],
                ..Default::default()
            },
            sample_rate: 48_000.0,
            trigger: QueuedTrigger::Immediate,
            update_id,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        };
        let build = |update_id| {
            state
                .build_prepared_patch(submission(update_id))
                .map_err(|e| e.message)
                .unwrap()
        };
        let commit = |prepared| {
            state
                .commit_prepared_patch(prepared, QueuedTrigger::Immediate, false, None)
                .map_err(|e| e.message)
                .unwrap()
        };

        commit(build(1));
        let staged = build(2);
        let stamp = state.edit_stamp();
        let edited = state
            .edit_module(
                "sig".into(),
                "$signal".into(),
                crate::param_edits::tests::set_value(3.0),
                48_000.0,
            )
            .unwrap();
        assert!(edited.iter().all(|module| module.update_id == 1));
        commit(staged);

        let replayed = state.replay_edits_since(2, stamp, 48_000.0);
        assert_eq!(replayed.len(), 1);
        let (module_type, module) = &replayed[0];
        assert_eq!(module_type, "$signal");
        assert_eq!((module.id.as_str(), module.update_id), ("sig", 2));
        assert_eq!(module.params["value"], serde_json::json!(3.0));
        assert_eq!(
            state.module_params(&["sig".to_string()])["sig"]["value"],
            serde_json::json!(3.0)
        );
        assert!(
            state
                .replay_edits_since(2, state.edit_stamp(), 48_000.0)
                .is_empty()
        );
    }
}
