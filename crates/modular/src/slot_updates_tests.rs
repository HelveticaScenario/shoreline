use std::collections::HashMap;

use modular_core::types::{ClockMessages, Message, PatchGraph};

use super::super::tests::{create_test_audio_state, module_spec};
use super::super::*;

/// An `AudioState` and the `AudioProcessor` its commands reach, sharing
/// one transport meter, module-state map and scope state.
fn create_test_state_and_processor() -> (AudioState, AudioProcessor) {
    let (cmd_tx, cmd_rx, err_tx, err_rx, garb_tx, garb_rx) = create_audio_channels();
    let midi = Arc::new(MidiInputManager::new());
    let state =
        AudioState::new_with_channels(cmd_tx, err_rx, garb_rx, 44_100.0, 2, Arc::clone(&midi), 1);
    let shared = AudioSharedState {
        stopped: Arc::clone(&state.stopped),
        scopes: Arc::clone(&state.scopes),
        vu_collection: Arc::clone(&state.vu_collection),
        module_states: Arc::clone(&state.module_states),
        midi_manager: midi,
        transport_meter: Arc::clone(&state.transport_meter),
        module_profile_collection: Arc::clone(&state.module_profile_collection),
    };
    let processor = AudioProcessor::new(cmd_rx, err_tx, garb_tx, shared, 44_100.0, 1);
    (state, processor)
}

#[test]
fn patch_structure_round_trip_and_mixer_mute_solo() {
    let state = create_test_audio_state();
    assert!(state.get_patch_structure().is_none());

    let graph = PatchGraph {
        modules: vec![
            module_spec("bass/saw", "$saw", serde_json::json!({ "freq": 0.0 })),
            module_spec(
                "__vuTap_bass",
                "$gain",
                serde_json::json!({ "input": 0.0, "level": 5.0 }),
            ),
            module_spec(
                "__vuMute_bass",
                "$signal",
                serde_json::json!({ "value": 5.0, "min": 0.0, "max": 5.0 }),
            ),
            module_spec(
                "__vuGate_bass",
                "_trackGate",
                serde_json::json!({
                    "input": 0.0,
                    "gate": [{ "type": "cable", "module": "__vuMute_bass", "port": "output", "lane": 0 }]
                }),
            ),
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
        mixer: Some(modular_core::types::PatchMixerSpec {
            strips: vec![modular_core::types::MixerStripSpec {
                key: "bass".into(),
                kind: modular_core::types::StripKind::Track,
                base_channel: 0,
                channels: 2,
                group: None,
                mute: false,
                solo: false,
                tap_module_id: "__vuTap_bass".into(),
                gate_module_id: Some("__vuGate_bass".into()),
                mute_module_id: Some("__vuMute_bass".into()),
                gain_module_id: None,
                pan_module_id: None,
                sends: vec![],
            }],
            main_gain_module_id: None,
            output_module_id: "ROOT_OUTPUT".into(),
        }),
        control_groups: Some(vec![]),
        ..Default::default()
    };

    let apply_res = state.apply_patch(
        PatchSubmission {
            graph,
            sample_rate: 44_100.0,
            update_id: 1,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
        },
        CommitTiming::on(QueuedTrigger::Immediate),
        None,
    );
    assert!(apply_res.is_ok(), "apply_patch should succeed");

    let snap = state
        .get_patch_structure()
        .expect("structure snapshot present");
    assert_eq!(snap.slots.len(), 1);
    assert_eq!(snap.slots[0].id, "track:bass");
    assert_eq!(snap.mixer.as_ref().unwrap().strips[0].key, "bass");

    // A quantized queued patch must NOT clobber the live playing structure
    // before it swaps, and cancelling it must keep the live structure intact.
    let queued_graph = PatchGraph {
        modules: vec![
            module_spec("lead/sine", "$sine", serde_json::json!({ "freq": 0.0 })),
            module_spec(
                "ROOT_OUTPUT",
                "$signal",
                serde_json::json!({ "value": 0.0 }),
            ),
        ],
        slots: Some(vec![modular_core::types::PatchSlotSpec {
            id: "track:lead".into(),
            kind: modular_core::types::SlotKind::Track,
            name: Some("lead".into()),
            module_ids: vec!["lead/sine".into()],
            hard_deps: vec![],
            symbolic_deps: vec![],
        }]),
        ..Default::default()
    };
    assert!(
        state
            .apply_patch(
                PatchSubmission {
                    graph: queued_graph,
                    sample_rate: 44_100.0,
                    update_id: 2,
                    wav_data: HashMap::new(),
                    drawing_data: HashMap::new(),
                    transport_meta: None,
                },
                CommitTiming::on(QueuedTrigger::NextBar),
                None,
            )
            .is_ok()
    );
    assert_eq!(
        state.get_patch_structure().unwrap().slots[0].id,
        "track:bass",
        "queued patch must not overwrite live structure before swap"
    );
    state.mark_queued_cancel();
    assert_eq!(
        state.get_patch_structure().unwrap().slots[0].id,
        "track:bass",
        "cancelling queued patch keeps live structure"
    );

    let (gates, rebuilt) = state
        .edit_mixer_mute_solo("bass", Some(true), None, 44_100.0)
        .expect("mute toggle succeeds");
    assert!(!gates["bass"]);
    assert_eq!(rebuilt.len(), 1);
    assert_eq!(rebuilt[0].id, "__vuMute_bass");
    assert_eq!(rebuilt[0].params["value"], serde_json::json!(0.0));

    state.request_stop();
    assert!(state.get_patch_structure().is_none());
}

#[test]
fn isolated_slot_updates_quantize_independently_and_fallback_on_topology_change() {
    let (state, mut processor) = create_test_state_and_processor();

    let graph = PatchGraph {
        modules: vec![
            module_spec(
                "ROOT_CLOCK",
                "_clock",
                serde_json::json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
            ),
            module_spec(
                "bass/sig",
                "$signal",
                serde_json::json!({ "value": 1.0, "min": 0.0, "max": 5.0 }),
            ),
            module_spec(
                "lead/sig",
                "$signal",
                serde_json::json!({ "value": 2.0, "min": 0.0, "max": 5.0 }),
            ),
            module_spec(
                "ROOT_OUTPUT",
                "$signal",
                serde_json::json!({ "value": 0.0 }),
            ),
        ],
        slots: Some(vec![
            modular_core::types::PatchSlotSpec {
                id: "track:bass".into(),
                kind: modular_core::types::SlotKind::Track,
                name: Some("bass".into()),
                module_ids: vec!["bass/sig".into()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            },
            modular_core::types::PatchSlotSpec {
                id: "track:lead".into(),
                kind: modular_core::types::SlotKind::Track,
                name: Some("lead".into()),
                module_ids: vec!["lead/sig".into()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            },
        ]),
        ..Default::default()
    };

    assert!(
        state
            .apply_patch(
                PatchSubmission {
                    graph,
                    sample_rate: 44_100.0,
                    update_id: 1,
                    wav_data: HashMap::new(),
                    drawing_data: HashMap::new(),
                    transport_meta: None,
                },
                CommitTiming::on(QueuedTrigger::Immediate),
                None,
            )
            .is_ok()
    );
    processor.process_commands();
    let (update, _) = processor.queued_update.take().unwrap();
    let applied_id = update.update_id;
    processor.apply_patch_update(update, 0);
    processor
        .transport_meter
        .write_applied_update_id(applied_id);

    // Start transport and step past bar 0's trigger pulse so ROOT_CLOCK's
    // `barTrigger` is low (mid-bar).
    let _ = processor
        .patch
        .dispatch_message(&Message::Clock(ClockMessages::Start));
    for _ in 0..256 {
        for m in processor.patch.sampleables.values() {
            m.start_block();
        }
        processor.eager_fill_clock(0, 1, 0);
        processor.process_all_modules_to(1);
    }

    let empty_wavs = HashMap::new();
    // Queue `track:bass` on NextBar and `track:lead` on Immediate concurrently!
    let bass_ok = state
        .try_apply_slot_update(
            "track:bass",
            &[module_spec(
                "bass/sig",
                "$signal",
                serde_json::json!({ "value": 3.5, "min": 0.0, "max": 5.0 }),
            )],
            44_100.0,
            &empty_wavs,
            QueuedTrigger::NextBar,
            None,
        )
        .unwrap();
    let lead_ok = state
        .try_apply_slot_update(
            "track:lead",
            &[module_spec(
                "lead/sig",
                "$signal",
                serde_json::json!({ "value": 4.5, "min": 0.0, "max": 5.0 }),
            )],
            44_100.0,
            &empty_wavs,
            QueuedTrigger::Immediate,
            None,
        )
        .unwrap();
    assert!(bass_ok && lead_ok);

    // Cable rewiring / structural change gracefully returns Ok(false) for full-swap fallback.
    let cable_fallback = state
        .try_apply_slot_update(
            "track:lead",
            &[module_spec(
                "lead/sig",
                "$signal",
                serde_json::json!({
                    "value": { "module": "bass/sig", "output": "output" },
                    "min": 0.0,
                    "max": 5.0
                }),
            )],
            44_100.0,
            &empty_wavs,
            QueuedTrigger::Immediate,
            None,
        )
        .unwrap();
    assert!(!cable_fallback);

    // Topology change (extra module in slot) gracefully returns Ok(false) for full-swap fallback.
    let topo_fallback = state
        .try_apply_slot_update(
            "track:lead",
            &[
                module_spec(
                    "lead/sig",
                    "$signal",
                    serde_json::json!({ "value": 4.5, "min": 0.0, "max": 5.0 }),
                ),
                module_spec("lead/extra", "$saw", serde_json::json!({ "freq": 0.0 })),
            ],
            44_100.0,
            &empty_wavs,
            QueuedTrigger::Immediate,
            None,
        )
        .unwrap();
    assert!(!topo_fallback);

    processor.process_commands();
    assert!(processor.has_queued_slot_updates());

    // Advance one frame: `track:lead` swaps immediately, `track:bass` stays queued for NextBar!
    for m in processor.patch.sampleables.values() {
        m.start_block();
    }
    processor.eager_fill_clock(0, 1, 0);
    assert!(processor.apply_ready_slot_updates(0, 0));
    // `track:bass` must still be queued (waiting for NextBar)
    assert!(processor.has_queued_slot_updates());

    // Step 500 samples (~11ms) so SwapGlide glides `lead/sig` smoothly from
    // 2.0 toward 4.5 while `bass/sig` remains untouched at 1.0 (waiting for NextBar).
    for _ in 0..500 {
        for m in processor.patch.sampleables.values() {
            m.start_block();
        }
        processor.eager_fill_clock(0, 1, 0);
        processor.process_all_modules_to(1);
    }
    let bass_val = processor.patch.sampleables["bass/sig"].get_value_at("output", 0, 0);
    let lead_val = processor.patch.sampleables["lead/sig"].get_value_at("output", 0, 0);
    assert!(
        (bass_val - 1.0).abs() < 1e-4,
        "bass stayed at 1.0, got {bass_val}"
    );
    assert!(
        lead_val > 3.5,
        "lead glided toward 4.5 after isolated swap, got {lead_val}"
    );

    // CancelQueuedUpdate must clear any remaining queued slot updates cleanly.
    assert!(state.send_command(GraphCommand::CancelQueuedUpdate).is_ok());
    processor.process_commands();
    assert!(!processor.has_queued_slot_updates());

    state.drain_garbage();
}

#[test]
fn a_slot_owning_root_clock_swaps_only_with_a_full_update() {
    let state = create_test_audio_state();
    let clock = |tempo: f64| {
        module_spec(
            "ROOT_CLOCK",
            "_clock",
            serde_json::json!({ "tempo": tempo, "numerator": 4, "denominator": 4 }),
        )
    };
    let graph = PatchGraph {
        modules: vec![
            clock(120.0),
            module_spec(
                "ROOT_OUTPUT",
                "$signal",
                serde_json::json!({ "value": 0.0 }),
            ),
        ],
        slots: Some(vec![modular_core::types::PatchSlotSpec {
            id: "setting:$setTempo".into(),
            kind: modular_core::types::SlotKind::GlobalSetting,
            name: None,
            module_ids: vec!["ROOT_CLOCK".into()],
            hard_deps: vec![],
            symbolic_deps: vec![],
        }]),
        ..Default::default()
    };
    state
        .apply_patch(
            PatchSubmission {
                graph,
                sample_rate: 44_100.0,
                update_id: 1,
                wav_data: HashMap::new(),
                drawing_data: HashMap::new(),
                transport_meta: None,
            },
            CommitTiming::on(QueuedTrigger::Immediate),
            None,
        )
        .map_err(|e| e.message)
        .unwrap();

    let isolated = state
        .try_apply_slot_update(
            "setting:$setTempo",
            &[clock(140.0)],
            44_100.0,
            &HashMap::new(),
            QueuedTrigger::Immediate,
            None,
        )
        .unwrap();
    assert!(!isolated);
}
