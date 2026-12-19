use std::collections::HashMap;

use modular_core::types::PatchGraph;

use super::super::tests::{create_test_audio_state, module_spec};
use super::super::*;

#[test]
fn prepare_patch_is_side_effect_free_until_commit() {
    let state = create_test_audio_state();
    assert!(state.get_patch_structure().is_none());

    let graph = PatchGraph {
        modules: vec![
            module_spec("bass/saw", "$saw", serde_json::json!({ "freq": 0.0 })),
            module_spec(
                "ROOT_OUTPUT",
                "$signal",
                serde_json::json!({ "value": 0.0 }),
            ),
        ],
        slots: Some(vec![modular_core::types::PatchSlotSpec {
            id: "track:bass".into(),
            kind: modular_core::types::SlotKind::Track,
            name: Some("bass".into()),
            module_ids: vec!["bass/saw".into()],
            hard_deps: vec![],
            symbolic_deps: vec![],
        }]),
        module_id_remaps: None,
        scopes: vec![],
        vu_meters: vec![],
        mixer: None,
        control_groups: None,
    };

    let prepared = state
        .build_prepared_patch(PatchSubmission {
            graph,
            sample_rate: 48_000.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 7,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        })
        .map_err(|e| e.message)
        .expect("build_prepared_patch should succeed");

    // Before commit: live patch structure and patch_edits must be untouched.
    assert!(state.get_patch_structure().is_none());
    assert!(state.patch_edits.lock().patches.is_empty());

    // Commit installs the prepared patch into patch_edits and enqueues the
    // audio-thread commands.
    state
        .commit_prepared_patch(prepared, QueuedTrigger::Immediate, true, None)
        .map_err(|e| e.message)
        .expect("commit_prepared_patch should succeed");
    assert!(state.get_patch_structure().is_some());
    assert_eq!(state.patch_edits.lock().patches.len(), 1);
}
