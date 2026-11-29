use serde_json::{Value, json};

use super::live::{PianorollLive, PianorollMeta};
use super::*;
use crate::module_state::ModuleStateMeta;
use crate::types::{OutputStruct, PatchUpdateHandler, Signal, StatefulModule};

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
    let row = trace["lanes"][0].as_array().unwrap();
    let newest = row.len() - 2;
    assert_eq!(
        row[newest - 2..],
        [json!(-0.2), json!(0.3), json!(1.0), json!(1.0)]
    );
    assert_eq!(row[0], Value::Null);
    assert_eq!(trace["width"], json!(1.0 / 16.0));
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
