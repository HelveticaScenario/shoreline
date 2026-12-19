use std::collections::HashMap;

use modular_core::types::{MixerStripSpec, ModuleSpec, PatchGraph, PatchMixerSpec, StripKind};
use serde_json::json;

use super::super::tests::{create_test_audio_state, module_spec};
use super::super::{AudioState, CommitTiming, PatchSubmission, QueuedTrigger};

const SR: f32 = 44_100.0;

/// A patch whose tracks are `(key, mute, solo)`, each muted by its own
/// `$signal`, which the patch sets open whatever the flags say.
fn mixed(tracks: &[(&str, bool, bool)]) -> PatchGraph {
    let mut modules: Vec<ModuleSpec> = vec![module_spec(
        "ROOT_OUTPUT",
        "$signal",
        json!({ "value": 0.0 }),
    )];
    let mut strips = Vec::new();
    for &(key, mute, solo) in tracks {
        let mute_id = format!("__vuMute_{key}");
        modules.push(module_spec(
            &format!("__vuTap_{key}"),
            "$gain",
            json!({ "input": 0.0, "level": 5.0 }),
        ));
        modules.push(module_spec(
            &mute_id,
            "$signal",
            json!({ "value": 5.0, "min": 0.0, "max": 5.0 }),
        ));
        modules.push(module_spec(
            &format!("__vuGate_{key}"),
            "_trackGate",
            json!({
                "input": 0.0,
                "gate": [{ "type": "cable", "module": mute_id, "port": "output", "lane": 0 }]
            }),
        ));
        strips.push(MixerStripSpec {
            key: key.to_string(),
            kind: StripKind::Track,
            base_channel: 0,
            channels: 2,
            group: None,
            mute,
            solo,
            tap_module_id: format!("__vuTap_{key}"),
            gate_module_id: Some(format!("__vuGate_{key}")),
            mute_module_id: Some(mute_id),
            gain_module_id: None,
            pan_module_id: None,
            sends: vec![],
        });
    }
    PatchGraph {
        modules,
        mixer: Some(PatchMixerSpec {
            strips,
            main_gain_module_id: None,
            output_module_id: "ROOT_OUTPUT".to_string(),
        }),
        ..Default::default()
    }
}

fn apply(state: &AudioState, graph: PatchGraph, update_id: u64, trigger: QueuedTrigger) {
    let applied = state.apply_patch(
        PatchSubmission {
            graph,
            sample_rate: SR,
            update_id,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
        },
        CommitTiming::on(trigger),
        None,
    );
    assert!(applied.is_ok(), "the patch applies");
}

fn mute_value(state: &AudioState, key: &str) -> f64 {
    let id = format!("__vuMute_{key}");
    state.module_params(std::slice::from_ref(&id))[&id]["value"]
        .as_f64()
        .unwrap()
}

#[test]
fn a_patch_starts_with_each_mute_module_at_its_gate() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[
            ("bass", false, false),
            ("lead", false, true),
            ("pad", true, false),
        ]),
        1,
        QueuedTrigger::Immediate,
    );
    assert_eq!(mute_value(&state, "bass"), 0.0, "closed by another's solo");
    assert_eq!(mute_value(&state, "lead"), 5.0);
    assert_eq!(mute_value(&state, "pad"), 0.0);
    let gates = state.mixer_gates(1).unwrap();
    assert_eq!(
        gates,
        HashMap::from([
            ("bass".to_string(), false),
            ("lead".to_string(), true),
            ("pad".to_string(), false),
        ])
    );
}

#[test]
fn a_click_rebuilds_only_the_mutes_whose_gate_changes() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("bass", false, false), ("lead", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    let (gates, rebuilt) = state
        .edit_mixer_mute_solo("lead", None, Some(true), SR)
        .unwrap();
    assert!(!gates["bass"]);
    assert!(gates["lead"]);
    let ids: Vec<&str> = rebuilt.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["__vuMute_bass"]);
    assert_eq!(rebuilt[0].params["value"], json!(0.0));
    assert_eq!(mute_value(&state, "bass"), 0.0);
    assert!(state.get_patch_structure().unwrap().mixer.unwrap().strips[1].solo);

    assert!(
        state
            .edit_mixer_mute_solo("missing", Some(true), None, SR)
            .is_err()
    );
}

#[test]
fn a_click_reaches_a_queued_patch_by_that_patchs_own_gates() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("bass", false, false), ("lead", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    apply(
        &state,
        mixed(&[
            ("bass", false, false),
            ("lead", false, false),
            ("pad", false, false),
        ]),
        2,
        QueuedTrigger::NextBar,
    );
    let (_, rebuilt) = state
        .edit_mixer_mute_solo("lead", None, Some(true), SR)
        .unwrap();
    let mut by_update: Vec<(u64, &str, bool)> = rebuilt
        .iter()
        .map(|r| (r.update_id, r.id.as_str(), r.queued))
        .collect();
    by_update.sort();
    assert_eq!(
        by_update,
        [
            (1, "__vuMute_bass", false),
            (2, "__vuMute_bass", true),
            (2, "__vuMute_pad", true),
        ]
    );
    let queued = state.mixer_gates(2).unwrap();
    assert!(!queued["pad"]);
    assert!(queued["lead"]);
}

#[test]
fn a_patch_compiled_before_a_click_takes_it_on() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("bass", false, false), ("lead", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    let before = state.begin_patch_update();
    state
        .edit_mixer_mute_solo("bass", Some(true), None, SR)
        .unwrap();

    let mut compiled_before = mixed(&[("bass", false, false), ("lead", false, false)]);
    state.apply_mixer_edits(&mut compiled_before, before);
    assert!(compiled_before.mixer.as_ref().unwrap().strips[0].mute);

    let after = state.begin_patch_update();
    let mut compiled_after = mixed(&[("bass", false, false), ("lead", false, false)]);
    state.apply_mixer_edits(&mut compiled_after, after);
    assert!(
        !compiled_after.mixer.as_ref().unwrap().strips[0].mute,
        "a patch read after the click has its own say"
    );
}

#[test]
fn a_staged_patch_takes_the_clicks_made_while_it_waited() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("bass", false, false), ("lead", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    let staged_at = state.edit_stamp();
    state
        .edit_mixer_mute_solo("bass", Some(true), None, SR)
        .unwrap();
    apply(
        &state,
        mixed(&[("bass", false, false), ("lead", false, false)]),
        2,
        QueuedTrigger::Immediate,
    );
    assert_eq!(mute_value(&state, "bass"), 5.0);

    let rebuilt = state.replay_mixer_edits_since(2, staged_at, SR);
    let ids: Vec<&str> = rebuilt.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["__vuMute_bass"]);
    assert_eq!(mute_value(&state, "bass"), 0.0);
    assert!(!state.mixer_gates(2).unwrap()["bass"]);
}

#[test]
fn a_slot_update_keeps_each_mute_module_at_its_gate() {
    let state = create_test_audio_state();
    let mut graph = mixed(&[("bass", true, false)]);
    graph.slots = Some(vec![modular_core::types::PatchSlotSpec {
        id: "track:bass".into(),
        kind: modular_core::types::SlotKind::Track,
        name: Some("bass".into()),
        module_ids: vec!["__vuMute_bass".into()],
        hard_deps: vec![],
        symbolic_deps: vec![],
    }]);
    apply(&state, graph, 1, QueuedTrigger::Immediate);
    let open = module_spec(
        "__vuMute_bass",
        "$signal",
        json!({ "value": 5.0, "min": 0.0, "max": 5.0 }),
    );
    let applied = state.try_apply_slot_update(
        "track:bass",
        &[open],
        SR,
        &HashMap::new(),
        QueuedTrigger::Immediate,
        None,
    );
    assert_eq!(applied, Ok(true));
    assert_eq!(mute_value(&state, "bass"), 0.0);
}

#[test]
fn a_mixer_that_does_not_fit_its_modules_leaves_every_mute_as_written() {
    let state = create_test_audio_state();
    let mut graph = mixed(&[("bass", false, false), ("lead", false, true)]);
    graph.mixer.as_mut().unwrap().strips[0].tap_module_id = "__vuTap_missing".to_string();
    apply(&state, graph, 1, QueuedTrigger::Immediate);

    assert_eq!(
        mute_value(&state, "bass"),
        5.0,
        "no solo applies without a mixer that clicks can reach"
    );
    assert!(state.get_patch_structure().is_none());
    assert!(
        state
            .edit_mixer_mute_solo("lead", None, Some(false), SR)
            .is_err()
    );
}
