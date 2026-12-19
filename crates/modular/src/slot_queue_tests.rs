//! Slot updates on the audio thread: each fires on its own trigger, reports
//! one outcome, and leaves the main thread's params matching what plays.

use serde_json::json;

use super::slot_outcomes::{SlotOutcome, SlotOutcomeKind};
use super::slot_routing::UpdateRoute;
use super::slot_test_rig::{BAR, BEAT, Rig, gain, gain_at, slotted};
use super::update_ledger::UpdateStatus;
use super::*;
use crate::commands::SlotUpdate;

/// Glides settle well within this many samples.
const SETTLE: usize = 8_192;

/// A rig playing a bass at 1 and a lead at 2, a little past the first bar
/// line.
fn playing() -> Rig {
    let mut rig = Rig::new();
    rig.run(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0)]),
        QueuedTrigger::Immediate,
    );
    rig.render(1_000, |_, _, _| {});
    rig
}

fn taper(level: f32) -> f32 {
    modular_core::dsp::utils::audio_taper(level)
}

fn kinds(outcomes: &[SlotOutcome], update_id: u64) -> Vec<SlotOutcomeKind> {
    outcomes
        .iter()
        .filter(|outcome| outcome.update_id == update_id)
        .map(|outcome| outcome.kind)
        .collect()
}

fn status(rig: &Rig, update_id: u64) -> UpdateStatus {
    rig.state.update_outcomes(&[update_id]).remove(0).status
}

/// Whether `changed` lands on `trigger` or the sample after it, where a
/// glide first moves off the value it starts from.
fn lands_on(changed: Option<usize>, trigger: usize) -> bool {
    changed.is_some_and(|at| at == trigger || at == trigger + 1)
}

#[test]
fn runs_waiting_for_a_beat_and_a_bar_each_fire_on_their_own() {
    let mut rig = playing();
    let (_, beat) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBeat,
    );
    let (_, bar) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 4.0)]),
        QueuedTrigger::NextBar,
    );
    assert!(matches!(beat.route, UpdateRoute::Slots) && beat.queued);
    assert!(matches!(bar.route, UpdateRoute::Slots) && bar.queued);

    let mut beat_at = None;
    let mut bar_at = None;
    let mut last = [1.0f32, 2.0];
    let mut changed = [None; 2];
    rig.render(BAR, |p, range, start| {
        let clock = &p.patch.sampleables["ROOT_CLOCK"];
        for (n, slot) in range.enumerate() {
            if beat_at.is_none() && clock.get_value_at("beatTrigger", 0, slot) >= 1.0 {
                beat_at = Some(start + n);
            }
            if bar_at.is_none() && clock.get_value_at("barTrigger", 0, slot) >= 1.0 {
                bar_at = Some(start + n);
            }
            for (i, id) in ["bass/gain", "lead/gain"].iter().enumerate() {
                let value = p.patch.sampleables[*id].get_value_at("output", 0, slot);
                if changed[i].is_none() && (value - last[i]).abs() > 1e-6 {
                    changed[i] = Some(start + n);
                }
                last[i] = value;
            }
        }
    });
    let (beat_at, bar_at) = (beat_at.unwrap(), bar_at.unwrap());
    assert!(beat_at < bar_at);
    assert!(
        lands_on(changed[0], beat_at),
        "bass at the beat: {changed:?} {beat_at}"
    );
    assert!(
        lands_on(changed[1], bar_at),
        "lead at the bar: {changed:?} {bar_at}"
    );
    rig.render(SETTLE, |_, _, _| {});
    assert!((rig.value("bass/gain") - 3.0).abs() < 1e-3);
    assert!((rig.value("lead/gain") - 4.0).abs() < 1e-3);
}

#[test]
fn a_patch_update_behind_a_slot_update_lands_with_it_on_the_bar() {
    let mut rig = playing();
    let (slot_run, _) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    let (whole, commit) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0), gain("pad", 1.0)]),
        QueuedTrigger::Immediate,
    );
    assert!(matches!(commit.route, UpdateRoute::Whole));
    assert_eq!(commit.trigger, QueuedTrigger::NextBar);
    assert!(commit.queued);

    rig.render(BAR - rig.rendered - 1, |_, _, _| {});
    assert!(!rig.processor.patch.sampleables.contains_key("pad/gain"));
    assert_eq!(status(&rig, whole), UpdateStatus::Pending);
    rig.render(BLOCK_AFTER, |_, _, _| {});
    assert!(rig.processor.patch.sampleables.contains_key("pad/gain"));
    let outcomes = rig.outcomes();
    assert_eq!(kinds(&outcomes, slot_run), [SlotOutcomeKind::Fired]);
    assert_eq!(status(&rig, slot_run), UpdateStatus::Applied);
    assert_eq!(status(&rig, whole), UpdateStatus::Applied);
}

const BLOCK_AFTER: usize = 256;

#[test]
fn a_slot_run_superseded_for_its_slot_never_plays_it() {
    let mut rig = playing();
    let (first, _) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    let (second, _) = rig.run(
        slotted(vec![gain("bass", 4.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    let outcomes = rig.outcomes();
    assert_eq!(kinds(&outcomes, first), [SlotOutcomeKind::Superseded]);
    assert_eq!(status(&rig, first), UpdateStatus::Cancelled);
    rig.render(BAR, |_, _, _| {});
    assert_eq!(kinds(&rig.outcomes(), second), [SlotOutcomeKind::Fired]);
    let outcome = rig.state.update_outcomes(&[second]).remove(0);
    assert_eq!(outcome.status, UpdateStatus::Applied);
    assert_eq!(outcome.fired_slots, ["track:bass"]);
}

#[test]
fn a_stop_or_a_cancel_discards_waiting_slot_updates() {
    let mut rig = playing();
    let (stopped, _) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    rig.state.request_stop();
    assert_eq!(status(&rig, stopped), UpdateStatus::Cancelled);
    rig.render(BLOCK_AFTER, |_, _, _| {});
    assert_eq!(
        kinds(&rig.outcomes(), stopped),
        [SlotOutcomeKind::Discarded]
    );

    let mut rig = playing();
    let (cancelled, _) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    rig.state.mark_queued_cancel();
    rig.state
        .send_command(GraphCommand::CancelQueuedUpdate)
        .unwrap();
    rig.render(BAR, |_, _, _| {});
    assert_eq!(
        kinds(&rig.outcomes(), cancelled),
        [SlotOutcomeKind::Discarded]
    );
    assert_eq!(status(&rig, cancelled), UpdateStatus::Cancelled);
    assert!((rig.value("bass/gain") - 1.0).abs() < 1e-6);
}

fn raw(update_id: u64, slot_index: u32, base_update_id: u64) -> GraphCommand {
    GraphCommand::QueuedSlotUpdate {
        update: Box::new(SlotUpdate {
            update_id,
            slot_index,
            base_update_id,
            modules: Vec::new(),
            at_bar: None,
        }),
        trigger: QueuedTrigger::NextBar,
    }
}

#[test]
fn stale_dropped_and_swapped_out_slot_updates_each_report_once() {
    let mut rig = playing();
    let playing_id = rig.processor.transport_meter.read_applied_update_id();
    for slot_index in 0..32 {
        rig.state
            .send_command(raw(100 + u64::from(slot_index), slot_index, playing_id))
            .unwrap();
    }
    rig.state.send_command(raw(200, 32, playing_id)).unwrap();
    rig.state
        .send_command(GraphCommand::QueuedSlotUpdate {
            update: Box::new(SlotUpdate {
                update_id: 201,
                slot_index: 0,
                base_update_id: playing_id + 50,
                modules: Vec::new(),
                at_bar: None,
            }),
            trigger: QueuedTrigger::Immediate,
        })
        .unwrap();
    rig.render(BLOCK_AFTER, |_, _, _| {});
    let outcomes = rig.outcomes();
    assert_eq!(kinds(&outcomes, 200), [SlotOutcomeKind::Dropped]);
    assert_eq!(kinds(&outcomes, 100), [SlotOutcomeKind::Superseded]);
    assert_eq!(kinds(&outcomes, 201), [SlotOutcomeKind::Stale]);

    // A whole update swapping in discards the rest.
    rig.run(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 1.0)]),
        QueuedTrigger::Immediate,
    );
    rig.render(BLOCK_AFTER, |_, _, _| {});
    let outcomes = rig.outcomes();
    for update_id in 101..132 {
        assert_eq!(kinds(&outcomes, update_id), [SlotOutcomeKind::Discarded]);
    }
}

#[test]
fn an_edit_after_a_quantized_slot_fires_keeps_what_it_played() {
    let mut rig = playing();
    rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    rig.render(BAR, |_, _, _| {});
    assert!(rig.edit("bass/gain", "$gain", "level", 4.5));
    rig.render(SETTLE, |_, _, _| {});
    assert!((rig.value("bass/gain") - 3.0 * taper(4.5)).abs() < 1e-3);
    assert_eq!(
        rig.stored("bass/gain"),
        Some(json!({ "input": 3.0, "level": 4.5 }))
    );
}

#[test]
fn an_edit_while_a_slot_update_waits_reaches_both_modules() {
    let mut rig = playing();
    rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    assert!(rig.edit("bass/gain", "$gain", "level", 4.5));
    rig.render(SETTLE, |_, _, _| {});
    assert!((rig.value("bass/gain") - taper(4.5)).abs() < 1e-3);
    rig.render(BAR, |_, _, _| {});
    rig.render(SETTLE, |_, _, _| {});
    assert!((rig.value("bass/gain") - 3.0 * taper(4.5)).abs() < 1e-3);
    assert_eq!(
        rig.stored("bass/gain"),
        Some(json!({ "input": 3.0, "level": 4.5 }))
    );
    // A run of the same text sends nothing: what plays is what it says.
    let (_, commit) = rig.run(
        slotted(vec![gain_at("bass", 3.0, 4.5), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    assert!(!commit.queued);
}

#[test]
fn a_sequence_shows_its_new_pattern_once_its_slot_fires() {
    let cycle = |source: &str| {
        let payload =
            modular_core::dsp::seq::seq_value::ParsedPatternPayload::parse_for_test(source);
        modular_core::types::ModuleSpec {
            id: "keys/cycle".into(),
            module_type: "$cycle".into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({ "pattern": serde_json::to_value(payload).unwrap() }),
        }
    };
    let shown = |rig: &Rig| {
        rig.state.get_module_states()["keys/cycle"]["param_spans"]["pattern"]["source"].clone()
    };
    let mut rig = Rig::new();
    rig.run(slotted(vec![cycle("c4 d4")]), QueuedTrigger::Immediate);
    rig.render(1_000, |_, _, _| {});
    assert_eq!(shown(&rig), json!("c4 d4"));

    let (_, commit) = rig.run(slotted(vec![cycle("e4 f4")]), QueuedTrigger::NextBar);
    assert!(matches!(commit.route, UpdateRoute::Slots));
    rig.render(BEAT, |_, _, _| {});
    assert_eq!(shown(&rig), json!("c4 d4"), "unchanged until it fires");
    rig.render(BAR, |_, _, _| {});
    assert_eq!(shown(&rig), json!("e4 f4"));
}

#[test]
fn an_older_run_landing_after_a_newer_one_leaves_the_landed_id_alone() {
    let mut rig = playing();
    let (bar_run, _) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        QueuedTrigger::NextBar,
    );
    let (now_run, _) = rig.run(
        slotted(vec![gain("bass", 3.0), gain("lead", 4.0)]),
        QueuedTrigger::Immediate,
    );
    let landed = |rig: &Rig| {
        rig.state
            .transport_meter
            .last_landed_update_id
            .load(std::sync::atomic::Ordering::Relaxed)
    };
    rig.render(BLOCK_AFTER, |_, _, _| {});
    assert_eq!(landed(&rig), now_run);
    rig.render(BAR, |_, _, _| {});
    assert_eq!(kinds(&rig.outcomes(), bar_run), [SlotOutcomeKind::Fired]);
    assert_eq!(landed(&rig), now_run);
}
