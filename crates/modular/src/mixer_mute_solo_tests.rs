use std::collections::HashMap;

use modular_core::types::{MixerStripSpec, ModuleSpec, PatchGraph, PatchMixerSpec, StripKind};
use serde_json::json;

use super::super::tests::{create_test_audio_state, module_spec};
use super::super::{AudioState, CommitTiming, PatchSubmission, QueuedTrigger};

pub(super) const SR: f32 = 44_100.0;

/// A patch whose tracks are `(key, mute, solo)`, each muted by its own
/// `$signal`, which the patch sets open whatever the flags say.
pub(super) fn mixed(tracks: &[(&str, bool, bool)]) -> PatchGraph {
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
            group: None,
            mute,
            solo,
            mute_module_id: mute_id,
        });
    }
    PatchGraph {
        modules,
        mixer: Some(PatchMixerSpec {
            strips,
            video: None,
        }),
        ..Default::default()
    }
}

fn submission(graph: PatchGraph, update_id: u64) -> PatchSubmission {
    PatchSubmission {
        graph,
        sample_rate: SR,
        update_id,
        wav_data: HashMap::new(),
        drawing_data: HashMap::new(),
        transport_meta: None,
    }
}

pub(super) fn apply(state: &AudioState, graph: PatchGraph, update_id: u64, trigger: QueuedTrigger) {
    let applied = state.apply_patch(
        submission(graph, update_id),
        CommitTiming::on(trigger),
        None,
    );
    assert!(applied.is_ok(), "the patch applies");
}

pub(super) fn mute_value(state: &AudioState, key: &str) -> f64 {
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
    let (click, rebuilt) = state
        .edit_mixer_mute_solo("lead", None, Some(true), SR)
        .unwrap();
    assert!(!click.gates["bass"]);
    assert!(click.gates["lead"]);
    let ids: Vec<&str> = rebuilt.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["__vuMute_bass"]);
    assert_eq!(rebuilt[0].params["value"], json!(0.0));
    assert_eq!(mute_value(&state, "bass"), 0.0);
    let strip_soloed = {
        let edits = state.patch_edits.lock();
        edits.patches[0].mixer.as_ref().unwrap().strips[1].solo
    };
    assert!(strip_soloed);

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
    let strips = state.mixer_spec(2).unwrap().strips;
    assert!(strips[1].solo);
    assert!(!strips[2].mute, "a gate another's solo shuts is no mute");
    assert!(state.mixer_spec(3).is_none());
}

/// Submit `graph` as update `update_id` for the next bar while stopped, which
/// leaves it waiting with no patch playing.
pub(super) fn submit_from_stopped(state: &AudioState, graph: PatchGraph, update_id: u64) {
    state.request_stop();
    let prepared = state
        .prepare_patch(submission(graph, update_id))
        .map_err(|e| e.message)
        .unwrap();
    state
        .commit_prepared_patch(prepared, CommitTiming::on(QueuedTrigger::NextBar))
        .map_err(|e| e.message)
        .unwrap();
}

#[test]
fn a_patch_waiting_for_its_first_bar_shows_its_mixer_but_takes_no_click() {
    let state = create_test_audio_state();
    submit_from_stopped(
        &state,
        mixed(&[("bass", true, false), ("lead", false, false)]),
        1,
    );
    let spec = state.mixer_spec(1).unwrap();
    assert!(spec.strips[0].mute);
    let gates = state.mixer_gates(1).unwrap();
    assert_eq!(
        gates,
        HashMap::from([("bass".to_string(), false), ("lead".to_string(), true)])
    );
    assert!(
        state
            .edit_mixer_mute_solo("lead", Some(true), None, SR)
            .is_err()
    );
    assert_eq!(state.mixer_spec(1).unwrap(), spec);

    state.transport_meter.write_applied_update_id(1);
    assert!(
        state
            .edit_mixer_mute_solo("lead", Some(true), None, SR)
            .is_ok()
    );
    assert!(state.mixer_spec(1).unwrap().strips[1].mute);
}

#[test]
fn a_patch_that_never_reaches_its_first_bar_shows_no_mixer() {
    let state = create_test_audio_state();
    submit_from_stopped(&state, mixed(&[("bass", false, false)]), 1);
    apply(
        &state,
        mixed(&[("lead", false, false)]),
        2,
        QueuedTrigger::NextBar,
    );
    assert!(state.mixer_spec(1).is_none(), "replaced");
    assert!(state.mixer_gates(1).is_none());
    assert!(state.mixer_spec(2).is_some());

    state.transport_meter.write_cancelled_update_id(2);
    assert!(state.mixer_spec(2).is_none(), "cancelled");
    assert!(state.mixer_gates(2).is_none());

    submit_from_stopped(&state, mixed(&[("bass", false, false)]), 3);
    assert!(state.mixer_spec(3).is_some());
    state.request_stop();
    assert!(state.mixer_spec(3).is_none(), "stopped");
}

#[test]
fn a_click_on_the_playing_patch_leaves_a_queued_one_of_another_buffer() {
    let state = create_test_audio_state();
    let tracks = [("bass", false, false), ("lead", false, false)];
    apply(&state, mixed(&tracks), 1, QueuedTrigger::Immediate);
    let stamp = state.edit_stamp();
    let switched = state.apply_patch(
        submission(mixed(&tracks), 2),
        CommitTiming {
            reset_clock: true,
            ..CommitTiming::on(QueuedTrigger::NextBar)
        },
        None,
    );
    assert!(switched.is_ok(), "the patch applies");
    let (click, rebuilt) = state
        .edit_mixer_mute_solo("lead", None, Some(true), SR)
        .unwrap();
    assert!(!click.gates["bass"]);
    assert!(rebuilt.iter().all(|r| r.update_id == 1));
    assert!(state.replay_mixer_edits_since(2, stamp, SR).is_empty());
    assert!(state.mixer_gates(2).unwrap()["bass"]);
}

#[test]
fn the_playing_mixer_outlasts_a_cancelled_queued_patch_until_a_stop() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("bass", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    apply(
        &state,
        mixed(&[("lead", false, false)]),
        2,
        QueuedTrigger::NextBar,
    );
    state.mark_queued_cancel();
    let (click, rebuilt) = state
        .edit_mixer_mute_solo("bass", Some(true), None, SR)
        .unwrap();
    assert_eq!(click.gates, HashMap::from([("bass".to_string(), false)]));
    assert_eq!(rebuilt.len(), 1);

    state.request_stop();
    assert!(state.mixer_gates(1).is_none());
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
fn strips_that_read_their_own_tap_keep_the_mixer() {
    let state = create_test_audio_state();
    let mut graph = mixed(&[
        ("echo", false, false),
        ("drums", false, false),
        ("verb", false, false),
        ("lead", true, false),
    ]);
    for key in ["echo", "drums", "verb"] {
        let id = format!("__vuTap_{key}");
        let tap = graph.modules.iter_mut().find(|m| m.id == id).unwrap();
        tap.params["input"] =
            json!([{ "type": "cable", "module": id, "port": "output", "lane": 0 }]);
    }
    let strips = &mut graph.mixer.as_mut().unwrap().strips;
    strips[1].kind = StripKind::Group;
    strips[2].kind = StripKind::Bus;

    let prepared = state
        .prepare_patch(submission(graph, 1))
        .map_err(|e| e.message)
        .unwrap();
    state
        .commit_prepared_patch(prepared, CommitTiming::on(QueuedTrigger::Immediate))
        .map_err(|e| e.message)
        .unwrap();
    assert_eq!(mute_value(&state, "lead"), 0.0, "muted from the start");
    assert_eq!(mute_value(&state, "echo"), 5.0);

    let (click, _) = state
        .edit_mixer_mute_solo("lead", Some(false), None, SR)
        .unwrap();
    assert!(click.gates["lead"]);
    assert_eq!(mute_value(&state, "lead"), 5.0);
    state
        .edit_mixer_mute_solo("lead", None, Some(true), SR)
        .unwrap();
    assert_eq!(mute_value(&state, "echo"), 0.0, "closed by the solo");
    assert_eq!(mute_value(&state, "verb"), 5.0, "a bus plays through solos");
}

#[test]
fn a_strip_whose_mute_module_is_missing_refuses_the_patch() {
    let state = create_test_audio_state();
    let mut graph = mixed(&[("bass", false, false), ("lead", true, false)]);
    graph
        .modules
        .retain(|module| module.id != "__vuMute_bass" && module.id != "__vuGate_bass");
    let refused = state
        .prepare_patch(submission(graph, 1))
        .err()
        .expect("the patch is refused");
    assert!(refused.errors.unwrap()[0].message.contains("__vuMute_bass"));
}

/// The gates after a click soloing `key` on the stopped patch of update
/// `update_id`.
fn solo_stopped(state: &AudioState, update_id: u64, key: &str) -> Option<HashMap<String, bool>> {
    state.edit_stopped_mute_solo(update_id, key, None, Some(true))
}

#[test]
fn a_click_after_a_stop_moves_only_the_gates_of_the_patch_that_played() {
    let state = create_test_audio_state();
    let tracks = [("bass", false, false), ("lead", false, false)];
    apply(&state, mixed(&tracks), 1, QueuedTrigger::Immediate);
    assert!(solo_stopped(&state, 1, "bass").is_none(), "it still plays");
    state
        .edit_mixer_mute_solo("lead", Some(true), None, SR)
        .unwrap();
    let before_stop = state.edit_stamp();
    state.request_stop();

    let click = |mute, solo| state.edit_stopped_mute_solo(1, "bass", mute, solo);
    let gates = |bass, lead| {
        Some(HashMap::from([
            ("bass".to_string(), bass),
            ("lead".to_string(), lead),
        ]))
    };
    assert_eq!(click(None, Some(true)), gates(true, false));
    assert_eq!(
        click(None, Some(false)),
        gates(true, false),
        "lead is muted"
    );
    assert_eq!(click(Some(true), None), gates(false, false));
    assert_eq!(solo_stopped(&state, 1, "lead"), gates(false, true));
    assert!(solo_stopped(&state, 1, "missing").is_none());

    // The next patch has its own say.
    let mut next = mixed(&tracks);
    state.apply_mixer_edits(&mut next, before_stop);
    assert_eq!(next, mixed(&tracks));
}

#[test]
fn a_stopped_mixer_answers_until_another_patch_takes_over() {
    let state = create_test_audio_state();
    assert!(solo_stopped(&state, 0, "bass").is_none(), "nothing played");
    apply(
        &state,
        mixed(&[("bass", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    submit_from_stopped(&state, mixed(&[("bass", false, false)]), 2);
    assert!(solo_stopped(&state, 2, "bass").is_none(), "it waits");
    assert!(solo_stopped(&state, 1, "bass").is_some());

    state.request_stop();
    assert!(solo_stopped(&state, 2, "bass").is_none(), "it never played");
    assert!(solo_stopped(&state, 1, "bass").is_some());

    submit_from_stopped(&state, mixed(&[("bass", false, false)]), 3);
    state.transport_meter.write_applied_update_id(3);
    assert!(solo_stopped(&state, 1, "bass").is_none());
    state.request_stop();
    assert!(solo_stopped(&state, 1, "bass").is_none());
    assert!(solo_stopped(&state, 3, "bass").is_some());
}

#[test]
fn a_replaced_engine_leaves_its_stopped_mixer_to_the_new_one() {
    let tracks = [("bass", false, false), ("lead", false, false)];
    for is_stopped in [false, true] {
        let old = create_test_audio_state();
        apply(&old, mixed(&tracks), 1, QueuedTrigger::Immediate);
        if is_stopped {
            old.request_stop();
        }
        let new = create_test_audio_state();
        new.take_stopped_mixer(&old);
        assert_eq!(
            solo_stopped(&new, 1, "bass"),
            Some(HashMap::from([
                ("bass".to_string(), true),
                ("lead".to_string(), false),
            ]))
        );

        // A stop that finds the new engine empty ends no patch.
        new.request_stop();
        assert!(solo_stopped(&new, 1, "bass").is_some());
    }
}
