//! Without a session clock an update with `at_bar` swaps in on the sample
//! ROOT_CLOCK's bar position reaches it, or on the next beat once passed,
//! whether it goes whole or slot by slot.

use super::slot_routing::UpdateRoute;
use super::slot_test_rig::{BAR, BEAT, Rig, gain, slotted};
use super::update_ledger::UpdateStatus;
use super::*;

/// A rig playing a bass at 1 and a lead at 2, a little into the first bar.
fn playing() -> Rig {
    let mut rig = Rig::new();
    rig.run(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0)]),
        QueuedTrigger::Immediate,
    );
    rig.render(1_000, |_, _, _| {});
    rig
}

fn at(at_bar: f64) -> CommitTiming {
    CommitTiming {
        trigger: QueuedTrigger::NextBar,
        reset_clock: false,
        at_bar: Some(at_bar),
    }
}

/// What a render of `frames` samples saw: the first sample ROOT_CLOCK's bar
/// position reached `bar`, the first beat trigger, and the first sample
/// `changed` held.
struct Seen {
    reached: Option<usize>,
    beat: Option<usize>,
    changed: Option<usize>,
}

fn watch(
    rig: &mut Rig,
    frames: usize,
    bar: f64,
    changed: impl Fn(&AudioProcessor, usize) -> bool,
) -> Seen {
    let mut seen = Seen {
        reached: None,
        beat: None,
        changed: None,
    };
    rig.render(frames, |p, range, start| {
        let clock = &p.patch.sampleables["ROOT_CLOCK"];
        for (n, slot) in range.enumerate() {
            if seen.changed.is_none() && changed(p, slot) {
                seen.changed = Some(start + n);
            }
            if seen.reached.is_none() && clock.get_value_at_f64("playhead", 0, slot) >= bar {
                seen.reached = Some(start + n);
            }
            if seen.beat.is_none() && clock.get_value_at("beatTrigger", 0, slot) >= 1.0 {
                seen.beat = Some(start + n);
            }
        }
    });
    seen
}

/// Whether the swap at `swapped` lands on `target`, the swap sample's clock
/// being stepped once more under the new patch.
fn lands_on(swapped: Option<usize>, target: Option<usize>) -> bool {
    matches!((swapped, target), (Some(s), Some(t)) if s == t || s == t + 1)
}

fn has_pad(p: &AudioProcessor, _: usize) -> bool {
    p.patch.sampleables.contains_key("pad/gain")
}

fn bass_moved(p: &AudioProcessor, slot: usize) -> bool {
    (p.patch.sampleables["bass/gain"].get_value_at("output", 0, slot) - 1.0).abs() > 1e-6
}

#[test]
fn a_whole_update_swaps_in_on_its_bar() {
    let mut rig = playing();
    let (id, commit) = rig.run_with(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 3.0)]),
        at(2.0),
    );
    assert!(matches!(commit.route, UpdateRoute::Whole));
    assert!(commit.queued);
    assert_eq!(commit.at_bar, Some(2.0));
    let seen = watch(&mut rig, 2 * BAR + BEAT, 2.0, has_pad);
    assert!(
        lands_on(seen.changed, seen.reached),
        "{:?} {:?}",
        seen.changed,
        seen.reached
    );
    assert!(seen.reached.unwrap() >= 2 * BAR - 2);
    assert_eq!(
        rig.state.update_outcomes(&[id]).remove(0).status,
        UpdateStatus::Applied
    );
}

#[test]
fn a_slot_update_swaps_in_on_a_beat_inside_the_bar() {
    let mut rig = playing();
    let (_, commit) = rig.run_with(
        slotted(vec![gain("bass", 3.0), gain("lead", 2.0)]),
        at(1.25),
    );
    assert!(matches!(commit.route, UpdateRoute::Slots));
    assert!(commit.queued);
    let seen = watch(&mut rig, 2 * BAR, 1.25, bass_moved);
    let reached = seen.reached.unwrap();
    assert!(reached.abs_diff(BAR + BEAT) <= 1, "{reached}");
    let changed = seen.changed.unwrap();
    assert!(changed.abs_diff(reached) <= 1, "{changed} {reached}");
}

#[test]
fn a_passed_bar_waits_for_the_next_beat() {
    for slots in [false, true] {
        let mut rig = playing();
        let graph = if slots {
            slotted(vec![gain("bass", 3.0), gain("lead", 2.0)])
        } else {
            slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 3.0)])
        };
        let (_, commit) = rig.run_with(graph, at(0.01));
        assert!(commit.queued);
        let seen = watch(
            &mut rig,
            BAR,
            f64::INFINITY,
            if slots { bass_moved } else { has_pad },
        );
        let beat = seen.beat.unwrap();
        assert!(beat.abs_diff(BEAT) <= 1, "{beat}");
        let changed = seen.changed.unwrap();
        assert!(
            changed.abs_diff(beat) <= 1,
            "slots {slots}: {changed} {beat}"
        );
    }
}

#[test]
fn a_stop_discards_an_update_waiting_for_its_bar() {
    for slots in [false, true] {
        let mut rig = playing();
        let graph = if slots {
            slotted(vec![gain("bass", 3.0), gain("lead", 2.0)])
        } else {
            slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 3.0)])
        };
        let (id, _) = rig.run_with(graph, at(1.0));
        rig.state.request_stop();
        rig.render(256, |_, _, _| {});
        assert_eq!(
            rig.state.update_outcomes(&[id]).remove(0).status,
            UpdateStatus::Cancelled,
            "slots {slots}"
        );
        assert!(rig.processor.queued_update.is_none());
        assert!(!rig.processor.has_queued_slot_updates());
    }
}

#[test]
fn a_superseding_update_keeps_its_bar() {
    let mut rig = playing();
    rig.run_with(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 3.0)]),
        at(1.0),
    );
    rig.run_with(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 4.0)]),
        at(2.0),
    );
    let seen = watch(&mut rig, 2 * BAR + BEAT, 2.0, has_pad);
    assert!(lands_on(seen.changed, seen.reached));
}

#[test]
fn a_quantized_update_without_a_bar_lands_on_the_bar_the_one_it_replaces_waits_for() {
    let mut rig = playing();
    rig.run_with(
        slotted(vec![gain("bass", 1.0), gain("lead", 2.0), gain("pad", 3.0)]),
        at(2.0),
    );
    rig.render(BAR / 2, |_, _, _| {});
    let (_, commit) = rig.run_with(
        slotted(vec![
            gain("bass", 1.0),
            gain("lead", 2.0),
            gain("pad", 3.0),
            gain("arp", 4.0),
        ]),
        CommitTiming {
            trigger: QueuedTrigger::NextBar,
            reset_clock: false,
            at_bar: None,
        },
    );
    assert!(commit.queued);
    let seen = watch(&mut rig, 2 * BAR + BEAT, 2.0, has_pad);
    assert!(
        lands_on(seen.changed, seen.reached),
        "{:?} {:?}",
        seen.changed,
        seen.reached
    );
}
