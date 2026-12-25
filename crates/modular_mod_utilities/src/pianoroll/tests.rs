use serde_json::{Value, json};

use super::live::{PianorollLive, PianorollMeta};
use super::*;
use modular_runtime::module_state::ModuleStateMeta;
use modular_runtime::types::{OutputStruct, PatchUpdateHandler, Signal, StatefulModule};

/// A history whose bins are a sixteenth of a bar wide, so bars land on
/// bin edges.
const HISTORY: f64 = ROLL_BINS as f64 / 16.0;

fn make(lanes: usize, gated: bool) -> Pianoroll {
    let mut outputs = PianorollOutputs::default();
    outputs.set_all_lanes(lanes);
    let mut roll = Pianoroll {
        params: PianorollParams {
            pitch: PolySignal::mono(Signal::Volts(0.0)),
            gate: gated.then(|| PolySignal::mono(Signal::Volts(0.0))),
            playhead: Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(0.0)))),
            history: HISTORY,
            trace: false,
            notes: true,
        },
        outputs,
        state: PianorollState::default(),
        lane_state: (0..lanes).map(|_| PianorollLane::default()).collect(),
        _lane_count: lanes,
        _channels: 1,
        _block_index: Default::default(),
        _connected: Default::default(),
    };
    roll.on_patch_update();
    roll
}

/// Run one sample at `bar` with `volts` of pitch and the gate at `gate`.
fn step(roll: &mut Pianoroll, bar: f64, volts: f32, gate: f32) {
    roll.params.pitch = PolySignal::mono(Signal::Volts(volts));
    if roll.params.gate.is_some() {
        roll.params.gate = Some(PolySignal::mono(Signal::Volts(gate)));
    }
    roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(
        bar as f32,
    ))));
    roll.update(48_000.0);
}

fn published(roll: &Pianoroll) -> Value {
    let mut live = PianorollLive::default();
    roll.write_module_state(&mut live);
    PianorollMeta.build_json(&live)
}

fn notes(roll: &Pianoroll) -> Vec<(i64, f64, Option<f64>)> {
    let json = published(roll);
    json["notes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| {
            (
                n[1].as_i64().unwrap(),
                n[2].as_f64().unwrap(),
                n[3].as_f64(),
            )
        })
        .collect()
}

#[test]
fn a_gate_starts_and_ends_each_note() {
    let mut roll = make(1, true);
    step(&mut roll, 0.0, 0.0, 5.0);
    step(&mut roll, 0.25, 0.0, 0.0);
    step(&mut roll, 0.5, 0.0, 5.0);
    step(&mut roll, 0.75, 0.0, 0.0);
    step(&mut roll, 1.0, 0.0, 0.0);
    assert_eq!(
        notes(&roll),
        vec![(0, 0.0, Some(0.25)), (0, 0.5, Some(0.75))]
    );
}

#[test]
fn a_repeated_note_keeps_its_gap_however_short() {
    let mut roll = make(1, true);
    step(&mut roll, 0.0, 0.0, 5.0);
    step(&mut roll, 0.4, 0.0, 5.0);
    // A dip far shorter than a bin, inside the bin starting at 0.5.
    step(&mut roll, 0.5, 0.0, 0.0);
    step(&mut roll, 0.5001, 0.0, 5.0);
    step(&mut roll, 0.9, 0.0, 5.0);
    let got = notes(&roll);
    assert_eq!(got.len(), 2);
    assert_eq!(got[0], (0, 0.0, Some(0.5)));
    assert_eq!((got[1].0, got[1].1), (0, 0.5));
}

#[test]
fn a_trace_keeps_each_bins_lowest_and_highest_pitch() {
    let mut roll = make(1, false);
    roll.params.trace = true;
    // A pitch wavering inside the first bin, then holding in the next.
    for (bar, semis) in [(0.0, 0.0), (0.01, 0.3), (0.02, -0.2), (0.0625, 1.0)] {
        step(&mut roll, bar, semis / 12.0, 0.0);
    }
    let trace = &published(&roll)["trace"];
    let first = ROLL_BINS - 2;
    assert_eq!(trace["lanes"][0], json!([[first, -0.2, 0.3, 1.0, 1.0]]));
    assert_eq!(trace["width"], json!(1.0 / 16.0));
}

#[test]
fn the_trace_follows_only_sounding_notes() {
    let mut roll = make(1, true);
    roll.params.trace = true;
    step(&mut roll, 0.0, 0.0, 5.0);
    step(&mut roll, 0.0625, 0.0, 0.0);
    step(&mut roll, 0.125, 0.0, 5.0);
    let first = ROLL_BINS - 3;
    assert_eq!(
        published(&roll)["trace"]["lanes"][0],
        json!([[first, 0.0, 0.0], [first + 2, 0.0, 0.0]])
    );
}

#[test]
fn a_small_rewind_keeps_what_was_recorded() {
    let mut roll = make(1, true);
    step(&mut roll, 3.0, 0.0, 5.0);
    step(&mut roll, 3.5, 0.0, 5.0);
    step(&mut roll, 3.499, 0.0, 5.0);
    step(&mut roll, 3.75, 0.0, 0.0);
    assert_eq!(notes(&roll), vec![(0, 3.0, Some(3.75))]);
}

#[test]
fn a_small_rewind_clears_bins_ahead_of_the_playhead() {
    let mut roll = make(1, true);
    roll.params.trace = true;
    let mut live = PianorollLive::default();
    step(&mut roll, 3.0, 0.0, 5.0);
    step(&mut roll, 3.5, 0.0, 5.0);
    roll.write_module_state(&mut live);
    // Rewind within REWIND_TOLERANCE and release the gate; bin at 3.5 must not
    // survive as a ghost note or trace when the playhead crosses 3.5 silently.
    step(&mut roll, 3.499, 0.0, 0.0);
    roll.write_module_state(&mut live);
    step(&mut roll, 3.5, 0.0, 0.0);
    step(&mut roll, 3.75, 0.0, 0.0);
    roll.write_module_state(&mut live);
    let json = PianorollMeta.build_json(&live);
    assert_eq!(json, published(&roll));
    assert_eq!(notes(&roll), vec![(0, 3.0, Some(3.5))]);
    let trace_first = json["trace"]["first"].as_f64().unwrap();
    let trace_width = json["trace"]["width"].as_f64().unwrap();
    for run in json["trace"]["lanes"][0].as_array().unwrap() {
        let items = run.as_array().unwrap();
        let start_bin = items[0].as_u64().unwrap() as usize;
        let bins = (items.len() - 1) / 2;
        let last_bar = trace_first + (start_bin + bins - 1) as f64 * trace_width;
        assert!(
            last_bar < 3.5 - 1e-9,
            "ghost trace bin at bar {last_bar} after rewind"
        );
    }
}

#[test]
fn publishing_bit_by_bit_matches_publishing_whole() {
    let mut roll = make(2, true);
    roll.params.trace = true;
    let mut live = PianorollLive::default();
    for i in 0..4000 {
        let bar = f64::from(i) * 0.01;
        let restart: f64 = if i == 2500 { -24.0 } else { 0.0 };
        let gate = if i % 7 < 4 { 5.0 } else { 0.0 };
        step(
            &mut roll,
            bar + restart.max(-bar),
            (i % 5) as f32 / 12.0,
            gate,
        );
        roll.write_module_state(&mut live);
    }
    assert_eq!(PianorollMeta.build_json(&live), published(&roll));
}

#[test]
fn a_trace_only_roll_names_no_notes() {
    let mut roll = make(1, true);
    roll.params.trace = true;
    roll.params.notes = false;
    step(&mut roll, 0.0, 0.0, 5.0);
    step(&mut roll, 0.5, 0.0, 5.0);
    let json = published(&roll);
    assert_eq!(json["notes"], json!([]));
    assert_eq!(json["chords"], json!([]));
    assert!(!json["trace"]["lanes"][0].as_array().unwrap().is_empty());
}

#[test]
fn a_wide_gate_records_only_the_pitchs_voices() {
    let mut roll = make(3, true);
    roll.params.gate = Some(PolySignal::poly(&[
        Signal::Volts(5.0),
        Signal::Volts(5.0),
        Signal::Volts(5.0),
    ]));
    roll.update(48_000.0);
    let mut live = PianorollLive::default();
    roll.write_module_state(&mut live);
    assert_eq!(live.bins.len(), 1);
}

#[test]
fn without_a_trace_the_poll_sends_none() {
    let mut roll = make(1, false);
    step(&mut roll, 0.0, 0.0, 0.0);
    assert_eq!(published(&roll).get("trace"), None);
}

#[test]
fn a_pitch_that_is_not_a_number_plays_no_note() {
    let mut roll = make(1, false);
    roll.params.trace = true;
    step(&mut roll, 0.0, 0.0, 0.0);
    for i in 1..8 {
        step(&mut roll, f64::from(i) * 0.0625, f32::NAN, 0.0);
    }
    step(&mut roll, 0.5, 0.0, 0.0);
    assert_eq!(notes(&roll), vec![(0, 0.0, Some(0.0625)), (0, 0.5, None)]);
}

#[test]
fn without_a_gate_a_note_starts_when_the_pitch_moves() {
    let mut roll = make(1, false);
    step(&mut roll, 0.0, 0.0, 0.0);
    step(&mut roll, 0.25, 0.0, 0.0);
    step(&mut roll, 0.5, 2.0 / 12.0, 0.0);
    assert_eq!(notes(&roll), vec![(0, 0.0, Some(0.5)), (2, 0.5, None)]);
}

#[test]
fn a_pitch_between_two_notes_does_not_flicker() {
    let mut roll = make(1, false);
    for (i, semis) in [0.0, 0.55, 0.45, 0.58, 0.42].into_iter().enumerate() {
        step(&mut roll, i as f64 * 0.25, semis / 12.0, 0.0);
    }
    assert_eq!(notes(&roll).len(), 1);
}

#[test]
fn an_audio_rate_pitch_stays_within_the_bins() {
    let mut roll = make(1, false);
    for i in 0..200_000 {
        let semis = (i % 24) as f32 - 12.0;
        step(&mut roll, i as f64 * 1e-4, semis / 12.0, 0.0);
    }
    assert!(notes(&roll).len() <= ROLL_BINS);
}

#[test]
fn notes_older_than_the_history_drop_off() {
    let mut roll = make(1, true);
    step(&mut roll, 0.0, 0.0, 5.0);
    step(&mut roll, 1.0, 0.0, 0.0);
    step(&mut roll, HISTORY + 2.0, 0.0, 0.0);
    assert!(notes(&roll).is_empty());
}

#[test]
fn the_clock_starting_over_clears_the_roll() {
    let mut roll = make(1, true);
    step(&mut roll, 3.0, 0.0, 5.0);
    step(&mut roll, 3.5, 0.0, 0.0);
    step(&mut roll, 0.0, 0.0, 0.0);
    assert!(notes(&roll).is_empty());
}

#[test]
fn the_poll_names_the_stacks_it_sees() {
    let mut roll = make(3, true);
    for bar in [0.0, 0.5, 1.0] {
        roll.params.pitch = PolySignal::poly(&[
            Signal::Volts(-1.0),
            Signal::Volts(-8.0 / 12.0),
            Signal::Volts(-5.0 / 12.0),
        ]);
        roll.params.gate = Some(PolySignal::mono(Signal::Volts(5.0)));
        roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(bar))));
        roll.update(48_000.0);
    }
    let json = published(&roll);
    assert_eq!(json["chords"], json!([[0.0, 1.0, "c3:M"]]));
    assert_eq!(json["notes"].as_array().unwrap().len(), 3);
}

#[test]
fn an_out_of_range_pitch_stays_one_sustained_note() {
    let mut roll = make(1, true);
    for i in 0..8 {
        step(&mut roll, f64::from(i) * 0.0625, 11.0, 5.0);
    }
    step(&mut roll, 0.5, 11.0, 0.0);
    assert_eq!(notes(&roll), vec![(127, 0.0, Some(0.5))]);
}

#[test]
fn extreme_or_non_finite_playheads_do_not_overflow_or_corrupt_bins() {
    let mut roll = make(1, true);
    let mut live = PianorollLive::default();
    step(&mut roll, 2.0, 0.0, 5.0);
    roll.write_module_state(&mut live);
    for bad in [f64::NAN, f64::INFINITY, -1e18, 1e18] {
        roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(
            bad as f32,
        ))));
        roll.update(48_000.0);
        roll.write_module_state(&mut live);
        assert_eq!(PianorollMeta.build_json(&live)["playhead"], Value::Null);
    }
    // Resuming at a valid playhead starts clean without painting a ghost note
    // across the gap or carrying a stale high SchmittTrigger state.
    step(&mut roll, 5.0, 0.0, 0.5);
    roll.write_module_state(&mut live);
    let json = PianorollMeta.build_json(&live);
    assert_eq!(json["playhead"], json!(5.0));
    assert_eq!(json["notes"], json!([]));
    assert_eq!(json, published(&roll));
}

#[test]
fn extreme_finite_pitch_does_not_emit_null_in_trace() {
    let mut roll = make(1, true);
    roll.params.trace = true;
    step(&mut roll, 0.0, f32::MAX, 5.0);
    let json = published(&roll);
    assert_eq!(json["trace"]["lanes"][0], json!([]));
}

#[test]
fn shrinking_pitch_under_a_wider_gate_clears_inactive_lanes() {
    let mut roll = make(2, true);
    roll.params.trace = true;
    let mut live = PianorollLive::default();
    roll.params.pitch = PolySignal::poly(&[Signal::Volts(0.0), Signal::Volts(4.0 / 12.0)]);
    roll.params.gate = Some(PolySignal::poly(&[Signal::Volts(5.0), Signal::Volts(5.0)]));
    roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(1.0))));
    roll.update(48_000.0);
    roll.write_module_state(&mut live);

    // Shrink pitch to 1 lane while keeping the 2-lane gate, with no poll in between.
    roll.params.pitch = PolySignal::mono(Signal::Volts(0.0));
    roll.on_patch_update();
    roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(1.5))));
    roll.update(48_000.0);

    // Widen pitch back to 2 lanes with lane 1 in the gate hysteresis band;
    // neither stale bar-1.0 bins nor a stale high gate may resurface on lane 1.
    roll.params.pitch = PolySignal::poly(&[Signal::Volts(0.0), Signal::Volts(4.0 / 12.0)]);
    roll.params.gate = Some(PolySignal::poly(&[Signal::Volts(5.0), Signal::Volts(0.5)]));
    roll.on_patch_update();
    roll.params.playhead = Some(LaneSum::from_poly(PolySignal::mono(Signal::Volts(2.0))));
    roll.update(48_000.0);
    roll.write_module_state(&mut live);
    let json = PianorollMeta.build_json(&live);
    assert_eq!(json, published(&roll));
    let lane1_notes: Vec<_> = json["notes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n[0].as_u64() == Some(1))
        .collect();
    assert!(
        lane1_notes.is_empty(),
        "stale lane 1 notes: {lane1_notes:?}"
    );
    assert_eq!(json["trace"]["lanes"][1], json!([]));
}
