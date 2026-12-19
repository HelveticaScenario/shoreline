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
            update_id: 7,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
        })
        .map_err(|e| e.message)
        .expect("build_prepared_patch should succeed");

    // Before commit: live patch structure and patch_edits must be untouched.
    assert!(state.get_patch_structure().is_none());
    assert!(state.patch_edits.lock().patches.is_empty());

    // Commit installs the prepared patch into patch_edits and enqueues the
    // audio-thread commands.
    state
        .commit_prepared_patch(
            prepared,
            CommitTiming {
                trigger: QueuedTrigger::Immediate,
                reset_clock: true,
                at_bar: None,
            },
        )
        .map_err(|e| e.message)
        .expect("commit_prepared_patch should succeed");
    assert!(state.get_patch_structure().is_some());
    assert_eq!(state.patch_edits.lock().patches.len(), 1);
}

#[test]
fn a_prepared_patch_never_committed_returns_its_scope_rings() {
    let state = create_test_audio_state();
    let lane = |lane: u32| modular_core::types::ScopeLane {
        module_id: "sig".into(),
        port_name: "output".into(),
        lane,
        side: None,
    };
    let submission = || PatchSubmission {
        graph: PatchGraph {
            modules: vec![
                module_spec("sig", "$signal", serde_json::json!({ "value": 1.0 })),
                module_spec(
                    "ROOT_OUTPUT",
                    "$signal",
                    serde_json::json!({ "value": 0.0 }),
                ),
            ],
            scopes: vec![modular_core::types::Scope {
                lanes: vec![lane(0), lane(1)],
                ms_per_frame: 10,
                trigger_threshold: None,
                range: (-5.0, 5.0),
                split: None,
                timebase_division: None,
                trigger_source: None,
                headless: None,
            }],
            ..Default::default()
        },
        sample_rate: 48_000.0,
        update_id: 1,
        wav_data: HashMap::new(),
        drawing_data: HashMap::new(),
        transport_meta: None,
    };
    let prepared = state
        .build_prepared_patch(submission())
        .map_err(|e| e.message)
        .unwrap();
    assert!(state.scope_ring_pool.lock().is_empty());

    state.recycle_prepared_patch(prepared);
    assert_eq!(state.scope_ring_pool.lock().len(), 2);

    let _next = state
        .build_prepared_patch(submission())
        .map_err(|e| e.message)
        .unwrap();
    assert!(
        state.scope_ring_pool.lock().is_empty(),
        "the next prepare reuses the recycled rings"
    );
}
