//! An update queued for the next bar or beat that mutes a track fades the
//! playing patch's gate so it lands shut on the swap, and nothing of the
//! track plays from the swap on.

use super::tests::{CountingMessageModule, create_test_processor_with_block_size, test_module};
use super::*;
use crate::track_gates::ClosingGate;
use modular_core::types::{ClockMessages, Message, ProcessingMode, ROOT_CLOCK_ID};

const SR: f32 = 44_100.0;
const BLOCK: usize = 64;
/// The gate's fade at `SR`.
const FADE: usize = 441;

/// A patch of a 120 BPM 4/4 clock and a gate on a steady 1 V, which never
/// crosses zero, so the gate can only fade. A closed gate is held shut by
/// the `$signal` `mute`.
fn gated(open: bool) -> PatchUpdate {
    let mut update = PatchUpdate::default();
    modular_core::insert_modules(
        &mut update.new_patch,
        [
            test_module(
                &ROOT_CLOCK_ID,
                "_clock",
                serde_json::json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
                ProcessingMode::Sample,
            ),
            test_module(
                "gate",
                "_trackGate",
                serde_json::json!({ "input": 1.0, "gate": if open { 5.0 } else { 0.0 } }),
                ProcessingMode::Sample,
            ),
        ],
        SR,
        BLOCK,
    )
    .unwrap();
    update.process_order_ids = vec![ROOT_CLOCK_ID.to_string(), "gate".into()];
    if !open {
        update.closing_gates = vec![ClosingGate {
            gate: "gate".into(),
            held_by: Some("mute".into()),
            released: false,
        }];
    }
    update
}

/// What happens to the queued update once its gate hears the countdown.
#[derive(Clone, Copy)]
enum Then {
    Swap,
    Cancel,
    /// The mixer rebuilds the update's `mute` `$signal`.
    Unmute,
}

/// Plays an open gate, queues an update closing it for `trigger` a quarter
/// second in, and returns the gate's output for `samples` samples with the
/// sample the update swapped in on, running each range as the audio
/// callback does. Inside the notice window, `then` cancels the update or
/// rebuilds its mute before the swap.
fn mute_on(trigger: QueuedTrigger, then: Then, samples: usize) -> (Vec<f32>, Option<usize>) {
    let (mut commands, mut processor) = create_test_processor_with_block_size(BLOCK);
    processor.apply_patch_update(Box::new(gated(true)), 0);
    processor.stopped.store(false, Ordering::SeqCst);
    processor
        .patch
        .dispatch_message(&Message::Clock(ClockMessages::Start))
        .unwrap();

    let port = match trigger {
        QueuedTrigger::NextBeat => "beatTrigger",
        _ => "barTrigger",
    };
    let mut out = Vec::with_capacity(samples);
    let mut swapped_at = None;
    let mut trigger = Some(trigger);
    let mut heard_at = None;
    while out.len() < samples {
        for module in processor.patch.sampleables.values() {
            module.start_block();
        }
        let mut pos = 0;
        while pos < BLOCK {
            if out.len() >= SR as usize / 4
                && let Some(trigger) = trigger.take()
            {
                processor.queued_update = Some((Box::new(gated(false)), trigger));
            }
            if heard_at.is_some_and(|at| out.len() >= at + FADE / 2) {
                heard_at = None;
                match then {
                    Then::Swap => {}
                    Then::Cancel => {
                        commands.push(GraphCommand::CancelQueuedUpdate).unwrap();
                    }
                    Then::Unmute => {
                        let mute = CountingMessageModule::boxed("mute", Default::default());
                        commands
                            .push(GraphCommand::SingleModuleUpdate {
                                module_id: "mute".into(),
                                module: mute,
                                update_id: 0,
                            })
                            .unwrap();
                    }
                }
                processor.process_commands();
            }
            let found = match processor.queued_update {
                Some(_) => processor.fill_and_scan_trigger(port, pos, BLOCK, 0),
                None => None,
            };
            let end = found.unwrap_or(BLOCK);
            processor.announce_closing_gates(pos, found, BLOCK, 0);
            processor.process_all_modules_to(end);
            let gate = &processor.patch.sampleables["gate"];
            out.extend((pos..end).map(|slot| gate.get_value_at("output", 0, slot)));
            if heard_at.is_none() && swapped_at.is_none() && out.last().is_some_and(|&y| y < 1.0) {
                heard_at = Some(out.len());
            }
            if found.is_some() {
                let (update, _) = processor.queued_update.take().unwrap();
                processor.apply_patch_update(update, end);
                swapped_at = Some(out.len());
            }
            pos = end;
        }
    }
    (out, swapped_at)
}

fn assert_lands_shut(out: &[f32], swap: usize) {
    assert_eq!(out[swap - FADE - 1], 1.0, "full until the fade");
    for (i, pair) in out[swap - FADE - 1..swap].windows(2).enumerate() {
        assert!(
            pair[1] < pair[0],
            "sample {i} of the fade does not fall: {pair:?}"
        );
    }
    assert_eq!(
        out[swap - 1],
        0.0,
        "shut on the last sample before the swap"
    );
    assert!(
        out[swap..].iter().all(|&y| y == 0.0),
        "the track plays after the swap"
    );
}

#[test]
fn a_mute_on_the_next_bar_lands_shut_on_the_bar() {
    let (out, swap) = mute_on(QueuedTrigger::NextBar, Then::Swap, 90_000);
    let swap = swap.expect("the update swapped in");
    assert!(swap.abs_diff(88_200) <= 1, "the bar at 120 BPM, not {swap}");
    assert_lands_shut(&out, swap);
}

#[test]
fn a_mute_on_the_next_beat_lands_shut_on_the_beat() {
    let (out, swap) = mute_on(QueuedTrigger::NextBeat, Then::Swap, 25_000);
    let swap = swap.expect("the update swapped in");
    assert!(
        swap.abs_diff(22_050) <= 1,
        "the beat at 120 BPM, not {swap}"
    );
    assert_lands_shut(&out, swap);
}

#[test]
fn a_cancel_inside_the_countdown_keeps_the_track_playing() {
    let (out, swap) = mute_on(QueuedTrigger::NextBar, Then::Cancel, 90_000);
    assert_eq!(swap, None);
    assert!(
        out[..88_200].iter().any(|&y| y < 1.0),
        "the countdown started"
    );
    assert!(
        out[90_000 - FADE..].iter().all(|&y| y == 1.0),
        "the gate reopens"
    );
}

#[test]
fn a_mixer_unmute_inside_the_countdown_keeps_the_track_playing() {
    let (out, swap) = mute_on(QueuedTrigger::NextBar, Then::Unmute, 90_000);
    let swap = swap.expect("the update swapped in");
    assert!(
        out[..swap].iter().any(|&y| y < 1.0),
        "the countdown started"
    );
    assert!(
        out[..swap].iter().all(|&y| y > 0.2),
        "the gate stops fading once the mute is gone"
    );
    assert!(out[swap - 1] > out[swap - 2], "and opens again");
}
