use std::collections::HashMap;

use modular_core::types::{
    MixerStripSpec, ModuleSpec, PatchGraph, PatchMixerSpec, PatchSlotSpec, Scope, ScopeLane,
    SlotKind, StripKind,
};
use serde_json::json;

use super::super::slot_test_rig::{Rig, gain, slotted};
use super::super::tests::{create_test_audio_state, module_spec};
use super::super::*;
use super::{UpdateRoute, Wiring};

fn is_slots(commit: &PatchCommit) -> bool {
    matches!(commit.route, UpdateRoute::Slots)
}

/// A rig playing a bass and a lead `$gain`, each in its own slot.
fn playing() -> Rig {
    let mut rig = Rig::new();
    rig.run(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0)]),
        QueuedTrigger::Immediate,
    );
    rig.render(BLOCK_FRAMES, |_, _, _| {});
    rig
}

const BLOCK_FRAMES: usize = 128;

/// A run of `modules` beside the lead, which keeps playing 2.
fn with_lead(mut modules: Vec<ModuleSpec>) -> PatchGraph {
    modules.push(gain("lead", 2.0));
    slotted(modules)
}

#[test]
fn a_param_change_swaps_only_its_slot() {
    let mut rig = playing();
    let (_, commit) = rig.run(with_lead(vec![gain("bass", 3.0)]), QueuedTrigger::Immediate);
    assert!(is_slots(&commit));
    assert!(!commit.queued);
    assert_eq!(commit.slots, vec!["track:bass".to_string()]);
    let edits = rig.state.patch_edits.lock();
    assert_eq!(edits.pending_slots.len(), 1);
    let update_id = edits.pending_slots[0].update_id;
    assert_eq!(edits.ledger.waiting_slots(update_id).count(), 1);
}

#[test]
fn a_run_changing_nothing_sends_nothing() {
    let mut rig = playing();
    let (update_id, commit) = rig.run(with_lead(vec![gain("bass", 1.0)]), QueuedTrigger::NextBar);
    assert!(is_slots(&commit));
    assert!(!commit.queued);
    assert!(commit.slots.is_empty());
    assert!(!rig.processor.has_queued_slot_updates());
    let outcome = &rig.state.update_outcomes(&[update_id])[0];
    assert_eq!(
        outcome.status,
        super::super::update_ledger::UpdateStatus::Applied
    );
}

#[test]
fn an_edit_above_a_slot_leaves_it_unsent() {
    let spanned = |slot: &str, input: f64, start: u32| {
        let spans = json!({ "input": { "start": start, "end": start + 1 } });
        module_spec(
            &format!("{slot}/gain"),
            "$gain",
            json!({ "input": input, "level": 5.0, "__argument_spans": spans }),
        )
    };
    let mut rig = Rig::new();
    rig.run(
        slotted(vec![spanned("bass", 1.0, 10), spanned("lead", 2.0, 40)]),
        QueuedTrigger::Immediate,
    );
    rig.render(BLOCK_FRAMES, |_, _, _| {});
    let (_, commit) = rig.run(
        slotted(vec![spanned("bass", 1.5, 10), spanned("lead", 2.0, 42)]),
        QueuedTrigger::NextBar,
    );
    assert!(is_slots(&commit));
    assert_eq!(commit.slots, vec!["track:bass".to_string()]);
}

#[test]
fn rewiring_a_cable_replaces_the_patch() {
    let mut rig = playing();
    let cable = json!({ "type": "cable", "module": "bass/gain", "port": "output", "lane": 0 });
    let lead = module_spec(
        "lead/gain",
        "$gain",
        json!({ "input": cable, "level": 5.0 }),
    );
    let (_, commit) = rig.run(
        slotted(vec![gain("bass", 1.0), lead]),
        QueuedTrigger::Immediate,
    );
    assert!(!is_slots(&commit));
}

#[test]
fn a_pattern_turning_to_chords_replaces_the_patch() {
    let pattern = |source: &str| {
        let payload =
            modular_core::dsp::seq::seq_value::ParsedPatternPayload::parse_for_test(source);
        module_spec(
            "keys/cycle",
            "$cycle",
            json!({ "pattern": serde_json::to_value(payload).unwrap() }),
        )
    };
    let mut rig = Rig::new();
    rig.run(slotted(vec![pattern("c4 d4")]), QueuedTrigger::Immediate);
    rig.render(BLOCK_FRAMES, |_, _, _| {});
    let (_, commit) = rig.run(slotted(vec![pattern("e4 f4")]), QueuedTrigger::Immediate);
    assert!(is_slots(&commit), "same lanes, same settlement");
    let (_, commit) = rig.run(
        slotted(vec![pattern("[c4,e4] d4")]),
        QueuedTrigger::Immediate,
    );
    assert!(!is_slots(&commit));
}

#[test]
fn a_range_that_bounds_an_output_differently_replaces_the_patch() {
    let signal = |params| module_spec("lfo/signal", "$signal", params);
    let mut rig = Rig::new();
    rig.run(
        slotted(vec![signal(json!({ "value": 1.0 }))]),
        QueuedTrigger::Immediate,
    );
    let (_, commit) = rig.run(
        slotted(vec![signal(
            json!({ "value": 1.0, "min": 0.0, "max": 5.0 }),
        )]),
        QueuedTrigger::Immediate,
    );
    assert!(!is_slots(&commit));
}

#[test]
fn adding_a_module_replaces_the_patch() {
    let mut rig = playing();
    let (_, commit) = rig.run(
        with_lead(vec![gain("bass", 1.0), gain("pad", 1.0)]),
        QueuedTrigger::Immediate,
    );
    assert!(!is_slots(&commit));
}

#[test]
fn a_scope_or_meter_change_replaces_the_patch() {
    let mut rig = playing();
    let mut graph = with_lead(vec![gain("bass", 1.0)]);
    graph.scopes.push(Scope {
        lanes: vec![ScopeLane {
            module_id: "bass/gain".into(),
            port_name: "output".into(),
            lane: 0,
            side: None,
        }],
        ms_per_frame: 10,
        trigger_threshold: None,
        range: (-5.0, 5.0),
        split: None,
        timebase_division: None,
        trigger_source: None,
        headless: None,
    });
    let (_, commit) = rig.run(graph, QueuedTrigger::Immediate);
    assert!(!is_slots(&commit));
}

#[test]
fn a_module_outside_every_slot_or_owning_root_clock_replaces_the_patch() {
    let mut rig = playing();
    let mut graph = with_lead(vec![gain("bass", 1.0)]);
    let clock = graph
        .modules
        .iter_mut()
        .find(|m| m.id == "ROOT_CLOCK")
        .unwrap();
    clock.params["tempo"] = json!(120.0);
    let (_, commit) = rig.run(graph.clone(), QueuedTrigger::Immediate);
    assert!(!is_slots(&commit), "ROOT_CLOCK outside every slot");

    graph.slots.as_mut().unwrap().push(PatchSlotSpec {
        id: "setting:$setTempo".into(),
        kind: SlotKind::GlobalSetting,
        name: None,
        module_ids: vec!["ROOT_CLOCK".into()],
        hard_deps: vec![],
        symbolic_deps: vec![],
    });
    rig.run(graph.clone(), QueuedTrigger::Immediate);
    graph
        .modules
        .iter_mut()
        .find(|m| m.id == "ROOT_CLOCK")
        .unwrap()
        .params["tempo"] = json!(140.0);
    let (_, commit) = rig.run(graph, QueuedTrigger::Immediate);
    assert!(!is_slots(&commit), "a slot owning ROOT_CLOCK");
}

#[test]
fn a_queued_patch_update_or_a_restart_takes_every_run_whole() {
    let mut rig = playing();
    let (_, commit) = rig.run(
        with_lead(vec![gain("bass", 1.0), gain("pad", 1.0)]),
        QueuedTrigger::NextBar,
    );
    assert!(!is_slots(&commit) && commit.queued);
    let (_, commit) = rig.run(
        with_lead(vec![gain("bass", 3.0), gain("pad", 1.0)]),
        QueuedTrigger::Immediate,
    );
    assert!(!is_slots(&commit), "a patch update is queued");

    let mut rig = playing();
    let (_, commit) = rig.run_with(
        with_lead(vec![gain("bass", 3.0)]),
        CommitTiming {
            trigger: QueuedTrigger::Immediate,
            reset_clock: true,
            at_bar: None,
        },
    );
    assert!(!is_slots(&commit), "a buffer switch restarts the clock");
}

#[test]
fn a_mixer_change_replaces_the_patch() {
    let graph = |channels: u32| {
        let mut graph = slotted(vec![gain("bass", 1.0)]);
        graph.modules.push(module_spec(
            "__vuTap_bass",
            "$gain",
            json!({ "input": 0.0, "level": 5.0 }),
        ));
        graph.mixer = Some(PatchMixerSpec {
            strips: vec![MixerStripSpec {
                key: "bass".into(),
                kind: StripKind::Track,
                base_channel: 0,
                channels,
                group: None,
                mute: false,
                solo: false,
                tap_module_id: "__vuTap_bass".into(),
                gate_module_id: None,
                mute_module_id: None,
                gain_module_id: None,
                pan_module_id: None,
                sends: vec![],
            }],
            main_gain_module_id: None,
            output_module_id: "ROOT_OUTPUT".into(),
        });
        graph
    };
    let mut rig = Rig::new();
    rig.run(graph(2), QueuedTrigger::Immediate);
    rig.render(BLOCK_FRAMES, |_, _, _| {});
    let (_, commit) = rig.run(graph(2), QueuedTrigger::Immediate);
    assert!(is_slots(&commit));
    let (_, commit) = rig.run(graph(1), QueuedTrigger::Immediate);
    assert!(!is_slots(&commit));
}

#[test]
fn a_patch_wired_alike_carries_only_the_same_devices_and_resources() {
    let data = || {
        Arc::new(modular_core::types::WavData::new(
            modular_core::types::SampleBuffer::new_zeroed(1, 4, 44_100.0),
            None,
        ))
    };
    let wav = data();
    let wiring = |device: &str, wav_data: &HashMap<String, Arc<modular_core::types::WavData>>| {
        Wiring::new(
            &HashMap::new(),
            vec![],
            vec![],
            (std::iter::once(device.to_string()).collect(), false),
            wav_data,
            &HashMap::new(),
        )
    };
    let loaded: HashMap<_, _> = [("/a.wav".to_string(), Arc::clone(&wav))].into();
    let playing = wiring("keys", &loaded);
    assert!(playing.carries(&wiring("keys", &loaded)));
    assert!(playing.carries(&wiring("keys", &HashMap::new())));
    assert!(!playing.carries(&wiring("pads", &loaded)));
    let reloaded: HashMap<_, _> = [("/a.wav".to_string(), data())].into();
    assert!(!playing.carries(&wiring("keys", &reloaded)));
}

#[test]
fn patch_structure_round_trip_and_mixer_mute_solo() {
    let state = create_test_audio_state();
    assert!(state.get_patch_structure().is_none());

    let graph = PatchGraph {
        modules: vec![
            module_spec("bass/saw", "$saw", json!({ "freq": 0.0 })),
            module_spec(
                "__vuTap_bass",
                "$gain",
                json!({ "input": 0.0, "level": 5.0 }),
            ),
            module_spec(
                "__vuMute_bass",
                "$signal",
                json!({ "value": 5.0, "min": 0.0, "max": 5.0 }),
            ),
            module_spec(
                "__vuGate_bass",
                "_trackGate",
                json!({
                    "input": 0.0,
                    "gate": [{ "type": "cable", "module": "__vuMute_bass", "port": "output", "lane": 0 }]
                }),
            ),
            module_spec("ROOT_OUTPUT", "$signal", json!({ "value": 0.0 })),
        ],
        slots: Some(vec![PatchSlotSpec {
            id: "track:bass".into(),
            kind: SlotKind::Track,
            name: Some("bass".into()),
            module_ids: vec!["bass/saw".into()],
            hard_deps: vec![],
            symbolic_deps: vec![],
        }]),
        mixer: Some(PatchMixerSpec {
            strips: vec![MixerStripSpec {
                key: "bass".into(),
                kind: StripKind::Track,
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
    let submission = |graph, update_id| PatchSubmission {
        graph,
        sample_rate: 44_100.0,
        update_id,
        wav_data: HashMap::new(),
        drawing_data: HashMap::new(),
        transport_meta: None,
    };
    state
        .apply_patch(
            submission(graph, 1),
            CommitTiming::on(QueuedTrigger::Immediate),
            None,
        )
        .map_err(|e| e.message)
        .unwrap();
    let snap = state.get_patch_structure().unwrap();
    assert_eq!(snap.slots[0].id, "track:bass");
    assert_eq!(snap.mixer.as_ref().unwrap().strips[0].key, "bass");

    // A queued patch keeps the playing structure until it swaps, and
    // cancelling it keeps it too.
    let queued = PatchGraph {
        modules: vec![
            module_spec("lead/sine", "$sine", json!({ "freq": 0.0 })),
            module_spec("ROOT_OUTPUT", "$signal", json!({ "value": 0.0 })),
        ],
        slots: Some(vec![PatchSlotSpec {
            id: "track:lead".into(),
            kind: SlotKind::Track,
            name: Some("lead".into()),
            module_ids: vec!["lead/sine".into()],
            hard_deps: vec![],
            symbolic_deps: vec![],
        }]),
        ..Default::default()
    };
    state
        .apply_patch(
            submission(queued, 2),
            CommitTiming::on(QueuedTrigger::NextBar),
            None,
        )
        .map_err(|e| e.message)
        .unwrap();
    assert_eq!(
        state.get_patch_structure().unwrap().slots[0].id,
        "track:bass"
    );
    state.mark_queued_cancel();
    assert_eq!(
        state.get_patch_structure().unwrap().slots[0].id,
        "track:bass"
    );

    let (gates, rebuilt) = state
        .edit_mixer_mute_solo("bass", Some(true), None, 44_100.0)
        .expect("mute toggle succeeds");
    assert!(!gates["bass"]);
    assert_eq!(rebuilt.len(), 1);
    assert_eq!(rebuilt[0].id, "__vuMute_bass");
    assert_eq!(rebuilt[0].params["value"], json!(0.0));

    state.request_stop();
    assert!(state.get_patch_structure().is_none());
}
