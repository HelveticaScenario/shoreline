//! An update queued for the next bar or beat that mutes a track fades the
//! playing patch's gate so it lands shut on the swap, and nothing of the
//! track plays from the swap on.

use super::tests::create_test_processor_with_block_size;
use super::*;
use modular_core::types::{ClockMessages, Message, ProcessingMode, ROOT_CLOCK_ID};

const SR: f32 = 44_100.0;
const BLOCK: usize = 64;
/// The gate's fade at `SR`.
const FADE: usize = 441;

/// A patch of a 120 BPM 4/4 clock and a gate on a steady 1 V, which never
/// crosses zero, so the gate can only fade.
fn gated(open: bool) -> PatchUpdate {
    let deserializers = modular_core::dsp::get_params_deserializers();
    let module = |id: &str, module_type: &str, params, mode| {
        let cached = deserializers[module_type](params).unwrap();
        (
            id.to_string(),
            module_type.to_string(),
            modular_core::params::DeserializedParams {
                params: cached.params,
                lane_count: cached.lane_count,
                f64_inputs: false,
                channels: 1,
            },
            mode,
        )
    };
    let mut update = PatchUpdate::default();
    modular_core::insert_modules(
        &mut update.new_patch,
        [
            module(
                &ROOT_CLOCK_ID,
                "_clock",
                serde_json::json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
                ProcessingMode::Sample,
            ),
            module(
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
        update.closing_gates = vec!["gate".into()];
    }
    update
}

/// Plays an open gate, queues an update closing it for `trigger` a quarter
/// second in, and returns the gate's output for `samples` samples with the
/// sample the update swapped in on, running each range as the audio
/// callback does.
fn mute_on(trigger: QueuedTrigger, samples: usize) -> (Vec<f32>, usize) {
    let (_cmd, mut processor) = create_test_processor_with_block_size(BLOCK);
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
            let found = match processor.queued_update {
                Some(_) => processor.fill_and_scan_trigger(port, pos, BLOCK, 0),
                None => None,
            };
            let end = found.unwrap_or(BLOCK);
            processor.announce_closing_gates(pos, found, BLOCK);
            processor.process_all_modules_to(end);
            let gate = &processor.patch.sampleables["gate"];
            out.extend((pos..end).map(|slot| gate.get_value_at("output", 0, slot)));
            if found.is_some() {
                let (update, _) = processor.queued_update.take().unwrap();
                processor.apply_patch_update(update, end);
                swapped_at = Some(out.len());
            }
            pos = end;
        }
    }
    (out, swapped_at.expect("the update swapped in"))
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
    let (out, swap) = mute_on(QueuedTrigger::NextBar, 90_000);
    assert!(swap.abs_diff(88_200) <= 1, "the bar at 120 BPM, not {swap}");
    assert_lands_shut(&out, swap);
}

#[test]
fn a_mute_on_the_next_beat_lands_shut_on_the_beat() {
    let (out, swap) = mute_on(QueuedTrigger::NextBeat, 25_000);
    assert!(
        swap.abs_diff(22_050) <= 1,
        "the beat at 120 BPM, not {swap}"
    );
    assert_lands_shut(&out, swap);
}
