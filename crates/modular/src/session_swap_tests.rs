//! Updates a session places on its timeline: the incoming patch plays the
//! beat it lands on, and starts its first bar where the timeline restarts.

use super::tests::{create_test_processor_with_block_size, test_module};
use super::*;
use crate::session_clock::SessionClockConfig;
use modular_core::dsp::seq::seq_value::ParsedPatternPayload;
use modular_core::types::{ClockMessages, Message, ProcessingMode, ROOT_CLOCK_ID};

const SR: f32 = 48_000.0;
const BLOCK: usize = 64;
/// One bar at 120 BPM in 4/4.
const BAR: f64 = 96_000.0;
/// Where a landing falls in the callback each case renders.
const LEAD: usize = 300;
const FRAMES: usize = BLOCK * 8;

/// A 120 BPM 4/4 clock and a `$cycle` stepping through `notes` every beat.
fn patch(notes: &str) -> PatchUpdate {
    let mut update = PatchUpdate::default();
    let pattern = serde_json::to_value(ParsedPatternPayload::parse_for_test(notes)).unwrap();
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
                "seq",
                "$cycle",
                serde_json::json!({ "pattern": pattern }),
                ProcessingMode::Sample,
            ),
        ],
        SR,
        BLOCK,
    )
    .unwrap();
    update.new_patch.rebuild_message_listeners();
    update.process_order_ids = vec![ROOT_CLOCK_ID.to_string(), "seq".into()];
    update
}

/// A session at bar 0 at time 0, 120 BPM in 4/4, which counts from bar 0
/// again at `restart_at`.
fn session(restart_at: Option<f64>) -> SessionClockConfig {
    SessionClockConfig {
        origin_ms: 0.0,
        origin_bar: 0.0,
        tempo: 120.0,
        numerator: 4,
        denominator: 4,
        next_origin_bar: restart_at,
        next_tempo: restart_at.map(|_| 120.0),
        next_numerator: restart_at.map(|_| 4),
        next_denominator: restart_at.map(|_| 4),
        next_reset_bar: restart_at.map(|_| true),
        restart_epoch: None,
    }
}

const PORTS: [(&str, &str); 6] = [
    ("seq", "trig"),
    ("ROOT_CLOCK", "beatTrigger"),
    ("ROOT_CLOCK", "barTrigger"),
    ("ROOT_CLOCK", "ppqTrigger"),
    ("ROOT_CLOCK", "grooveTrigger"),
    ("seq", "cv"),
];

/// Plays `0 1 2 3` in a session until `update` lands on `at_bar`, which the
/// session reached `late` samples before sample [`LEAD`], running each range
/// as the audio callback does. Returns [`PORTS`] on every sample and the
/// sample the update swapped in on.
fn land(
    config: SessionClockConfig,
    mut update: PatchUpdate,
    at_bar: f64,
    late: f64,
) -> (Vec<[f32; PORTS.len()]>, usize) {
    let (_commands, mut processor) = create_test_processor_with_block_size(BLOCK);
    processor.apply_patch_update(Box::new(patch("0 1 2 3")), 0);
    processor.stopped.store(false, Ordering::SeqCst);
    processor
        .patch
        .dispatch_message(&Message::Clock(ClockMessages::Start))
        .unwrap();
    processor.external_clock.install_session_clock(Some(config));
    let start = at_bar * BAR + late - LEAD as f64;
    processor.external_clock.session.capture_buffer_state_at(
        start * 1_000.0 / SR as f64,
        SR,
        FRAMES,
        true,
    );
    update.at_bar = Some(at_bar);
    processor.queued_update = Some((Box::new(update), QueuedTrigger::NextBeat));

    let mut out = Vec::with_capacity(FRAMES);
    let mut swapped_at = None;
    while out.len() < FRAMES {
        for module in processor.patch.sampleables.values() {
            module.start_block();
        }
        if processor.queued_update.is_none() {
            processor.eager_fill_clock(0, BLOCK, out.len());
        }
        let mut pos = 0;
        while pos < BLOCK {
            let found = processor
                .queued_update
                .as_ref()
                .and_then(|(update, trigger)| {
                    processor.scan_for_swap(trigger, update.at_bar, pos, BLOCK, out.len())
                });
            let end = found.unwrap_or(BLOCK);
            processor.process_all_modules_to(end);
            out.extend((pos..end).map(|slot| {
                PORTS.map(|(id, port)| processor.patch.sampleables[id].get_value_at(port, 0, slot))
            }));
            pos = end;
            if found.is_some() {
                let (update, _) = processor.queued_update.take().unwrap();
                processor.apply_patch_update(update, pos);
                swapped_at = Some(out.len());
                processor.patch.sampleables[&*ROOT_CLOCK_ID].set_initial_index(pos);
                processor.eager_fill_clock(pos, BLOCK, out.len());
            }
        }
    }
    (out, swapped_at.expect("the update swapped in"))
}

/// The samples the pattern's, beat, bar and PPQ triggers rise on, from sample
/// `from`.
fn rises(out: &[[f32; PORTS.len()]], from: usize) -> [Vec<usize>; 4] {
    std::array::from_fn(|port| {
        (from..out.len())
            .filter(|&i| out[i][port] > 2.5 && out[i - 1][port] < 2.5)
            .collect()
    })
}

/// How long before a sample a landing falls, in samples. The negative ones
/// fall after it, some of them within rounding of it.
const LATE: [f64; 8] = [0.0, 0.4, 1e-3, -5e-7, -5e-6, -9e-5, -1e-3, -0.4];

/// `4 5 6 7`, from the buffer already playing on this peer and from another.
/// Peers can differ in that, but all follow the one timeline.
fn updates() -> [PatchUpdate; 2] {
    [false, true].map(|reset_clock| PatchUpdate {
        reset_clock,
        ..patch("4 5 6 7")
    })
}

#[test]
fn an_update_the_timeline_restarts_at_starts_its_first_bar() {
    for at_bar in [5.0, 5.25, 5.5, 5.75] {
        for late in LATE {
            for update in updates() {
                let name = format!("bar {at_bar}, {late} late, {}", update.reset_clock);
                let (out, swap) = land(session(Some(at_bar)), update, at_bar, late);
                assert!(swap.abs_diff(LEAD) <= 1, "{name}: {swap}");
                assert_eq!(rises(&out, swap), [0; 4].map(|_| vec![swap]), "{name}");
                let [.., groove, note] = out[swap];
                assert_eq!([groove, note], [5.0, 4.0], "{name}");
            }
        }
    }
}

#[test]
fn an_immediate_buffer_switch_starts_its_first_bar_after_the_lead_in() {
    let (out, swap) = land(session(None), patch("4 5 6 7"), 0.0, 0.4);
    assert_eq!(swap, LEAD);
    assert_eq!(rises(&out, swap)[1..], [0; 3].map(|_| vec![swap]));
}

#[test]
fn the_incoming_patch_plays_the_beat_it_lands_on() {
    for (at_bar, before, note) in [
        (5.0, 3.0, 4.0),
        (5.25, 0.0, 5.0),
        (5.5, 1.0, 6.0),
        (5.75, 2.0, 7.0),
    ] {
        for late in LATE {
            for update in updates() {
                let name = format!("bar {at_bar}, {late} late, {}", update.reset_clock);
                let (out, swap) = land(session(None), update, at_bar, late);
                let [pattern, beat, bar, _] = rises(&out, 1);
                assert_eq!([pattern, beat], [0; 2].map(|_| vec![swap]), "{name}");
                assert_eq!(bar.is_empty(), at_bar.fract() != 0.0, "{name}");
                assert_eq!([out[swap - 1][5], out[swap][5]], [before, note], "{name}");
            }
        }
    }
}
