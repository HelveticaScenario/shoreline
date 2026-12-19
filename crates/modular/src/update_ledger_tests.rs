use std::collections::HashMap;

use serde_json::json;

use super::super::slot_test_rig::{BAR, Rig, gain_at, slotted};
use super::super::*;
use super::*;

fn outcome(update_id: u64, slot_index: u32, kind: SlotOutcomeKind) -> SlotOutcome {
    SlotOutcome {
        update_id,
        slot_index,
        kind,
    }
}

fn sent(index: u32, id: &str) -> SlotRecord {
    SlotRecord::sent(index, id.to_string(), vec![format!("{id}/gain")])
}

#[test]
fn a_slot_run_stands_pending_until_every_slot_reports() {
    let mut ledger = UpdateLedger::default();
    ledger.record_slots(5, vec![sent(0, "track:a"), sent(1, "track:b")]);
    let status = |ledger: &UpdateLedger| ledger.outcome(5, 0, 0);
    assert_eq!(status(&ledger).status, UpdateStatus::Pending);
    ledger.settle_slot(outcome(5, 1, SlotOutcomeKind::Superseded));
    assert_eq!(status(&ledger).status, UpdateStatus::Pending);
    ledger.settle_slot(outcome(5, 0, SlotOutcomeKind::Fired));
    let settled = status(&ledger);
    assert_eq!(settled.status, UpdateStatus::Applied);
    assert_eq!(settled.fired_slots, ["track:a"]);

    ledger.record_slots(6, vec![sent(0, "track:a")]);
    ledger.settle_slot(outcome(6, 0, SlotOutcomeKind::Dropped));
    assert_eq!(ledger.outcome(6, 0, 0).status, UpdateStatus::Cancelled);
}

#[test]
fn a_whole_update_settles_by_the_ids_the_audio_thread_reports() {
    let mut ledger = UpdateLedger::default();
    ledger.record_whole(3);
    ledger.record_whole(4);
    ledger.settle_wholes(2, 4);
    assert_eq!(ledger.outcome(3, 2, 4).status, UpdateStatus::Cancelled);
    assert_eq!(ledger.outcome(4, 2, 4).status, UpdateStatus::Cancelled);
    ledger.record_whole(7);
    ledger.settle_wholes(7, 4);
    assert_eq!(ledger.outcome(7, 7, 4).status, UpdateStatus::Applied);
    assert_eq!(
        ledger.outcome(3, 7, 4).status,
        UpdateStatus::Cancelled,
        "settled once"
    );
    assert_eq!(ledger.outcome(9, 7, 4).status, UpdateStatus::Pending);
}

#[test]
fn the_ledger_forgets_its_oldest_runs() {
    let mut ledger = UpdateLedger::default();
    for update_id in 1..=(LEDGER_RUNS as u64 + 1) {
        ledger.record_slots(update_id, vec![sent(0, "track:a")]);
    }
    assert!(!ledger.is_slot_run(1));
    assert!(ledger.is_slot_run(2));
}

#[test]
fn a_full_ledger_forgets_a_settled_run_before_a_waiting_one() {
    let mut ledger = UpdateLedger::default();
    ledger.record_slots(1, vec![sent(0, "track:a")]);
    for update_id in 2..=(LEDGER_RUNS as u64) {
        ledger.record_whole(update_id);
    }
    ledger.settle_wholes(LEDGER_RUNS as u64, 0);
    ledger.record_whole(LEDGER_RUNS as u64 + 1);
    assert!(ledger.is_slot_run(1), "the waiting slot run stays");
    assert_eq!(ledger.waiting_slots(1).collect::<Vec<_>>(), [0]);
    assert!(
        ledger
            .settle_slot(outcome(1, 0, SlotOutcomeKind::Fired))
            .is_some()
    );
    assert_eq!(ledger.outcome(1, 0, 0).status, UpdateStatus::Applied);
    assert!(
        ledger
            .settle_slot(outcome(1, 0, SlotOutcomeKind::Fired))
            .is_none(),
        "a slot settles once"
    );
}

/// Marsaglia's xorshift64, so the randomized run needs no new dependency.
struct XorShift(u64);

impl XorShift {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    /// One of the values 0.5, 1.0 … 4.5.
    fn volts(&mut self) -> f64 {
        (self.below(9) + 1) as f64 / 2.0
    }
}

const PARTS: [&str; 4] = ["a", "b", "c", "d"];

/// The patch the test's source holds: each part's `(input, level)`, and
/// whether the pad, which only a whole update adds or removes, plays.
#[derive(Clone)]
struct Source {
    parts: [(f64, f64); 4],
    pad: bool,
}

impl Source {
    fn graph(&self) -> modular_core::types::PatchGraph {
        let mut modules: Vec<_> = PARTS
            .iter()
            .zip(self.parts)
            .map(|(part, (input, level))| gain_at(part, input, level))
            .collect();
        if self.pad {
            modules.push(gain_at("pad", 1.0, 5.0));
        }
        slotted(modules)
    }
}

const TRIGGERS: [QueuedTrigger; 3] = [
    QueuedTrigger::Immediate,
    QueuedTrigger::NextBeat,
    QueuedTrigger::NextBar,
];

/// Plays random runs, edits, stops, cancels and renders, then checks that
/// the params the main thread stores are what the audio thread plays and
/// that every slot update reported exactly one outcome.
fn play_randomly(seed: u64, steps: usize) {
    let mut rng = XorShift(seed.max(1));
    let mut rig = Rig::new();
    let mut source = Source {
        parts: [(1.0, 5.0); 4],
        pad: false,
    };
    let mut stopped = false;
    rig.run(source.graph(), QueuedTrigger::Immediate);
    let mut reported: HashMap<(u64, u32), usize> = HashMap::new();
    let mut tally = |rig: &mut Rig| {
        for outcome in rig.outcomes() {
            *reported
                .entry((outcome.update_id, outcome.slot_index))
                .or_default() += 1;
        }
    };
    for _ in 0..steps {
        match rng.below(10) {
            0..=3 => {
                for _ in 0..=rng.below(2) {
                    let part = rng.below(PARTS.len());
                    source.parts[part].0 = rng.volts();
                }
                if rng.below(5) == 0 {
                    source.pad = !source.pad;
                }
                rig.run(source.graph(), TRIGGERS[rng.below(TRIGGERS.len())]);
                stopped = false;
            }
            4 | 5 if !stopped => {
                let part = rng.below(PARTS.len());
                let level = rng.volts();
                // An edit no patch takes yet stays for patches compiled
                // before it, which this source never sends.
                if rig.edit(&format!("{}/gain", PARTS[part]), "$gain", "level", level) {
                    source.parts[part].1 = level;
                }
            }
            6 if rng.below(3) == 0 => {
                rig.state.request_stop();
                stopped = true;
            }
            7 if rng.below(2) == 0 => {
                // Cancelled changes never play, so the source goes back to
                // what does.
                rig.state.mark_queued_cancel();
                rig.state
                    .send_command(GraphCommand::CancelQueuedUpdate)
                    .unwrap();
                rig.render(1, |_, _, _| {});
                for (part, params) in PARTS.iter().zip(source.parts.iter_mut()) {
                    if let Some(stored) = rig.stored(&format!("{part}/gain")) {
                        *params = (
                            stored["input"].as_f64().unwrap(),
                            stored["level"].as_f64().unwrap(),
                        );
                    }
                }
                source.pad = rig.stored("pad/gain").is_some();
            }
            _ => {
                let frames = 1 + rng.below(BAR / 2);
                rig.render(frames, |_, _, _| {});
            }
        }
        tally(&mut rig);
    }
    // A stop, or a cancel of the patch a start sent, leaves nothing playing.
    rig.run(source.graph(), QueuedTrigger::Immediate);
    rig.render(2 * BAR + 8_192, |_, _, _| {});
    tally(&mut rig);

    // Prunes the patches the audio thread has replaced.
    rig.stored("a/gain");
    let edits = rig.state.patch_edits.lock();
    assert!(
        edits.pending_slots.is_empty(),
        "seed {seed}: every run settled"
    );
    assert_eq!(edits.patches.len(), 1, "seed {seed}");
    for (part, (input, level)) in PARTS.iter().zip(source.parts) {
        let id = format!("{part}/gain");
        let (_, stored) = &edits.patches[0].modules[&id];
        assert_eq!(
            stored,
            &json!({ "input": input, "level": level }),
            "seed {seed}: {id} stores its source"
        );
        let expected = input as f32 * modular_core::dsp::utils::audio_taper(level as f32);
        let played = rig.value(&id);
        assert!(
            (played - expected).abs() < 1e-3,
            "seed {seed}: {id} plays {played}, stores {expected}"
        );
    }
    for run in &edits.ledger.runs {
        for slot in run.slots.iter().flatten() {
            assert_eq!(
                reported.get(&(run.update_id, slot.index)),
                Some(&1),
                "seed {seed}: update {} slot {} reports once",
                run.update_id,
                slot.index
            );
        }
    }
}

#[test]
fn what_the_main_thread_stores_is_what_plays_after_random_runs() {
    let seed = std::env::var("SHORELINE_FUZZ_SEED")
        .ok()
        .and_then(|seed| seed.parse().ok());
    let runs = std::env::var("SHORELINE_FUZZ_RUNS")
        .ok()
        .and_then(|runs| runs.parse().ok())
        .unwrap_or(6u64);
    match seed {
        Some(seed) => play_randomly(seed, 40),
        None => {
            (1..=runs).for_each(|seed| play_randomly(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15), 40))
        }
    }
}
