use super::*;
use modular_runtime::types::{OutputStruct, Signal};

const SR: f32 = 48000.0;
const C: f32 = 0.0;
const E: f32 = 4.0 / 12.0;
const G: f32 = 7.0 / 12.0;

fn poly(values: &[f32]) -> PolySignal {
    let signals: Vec<Signal> = values.iter().map(|&v| Signal::Volts(v)).collect();
    PolySignal::poly(&signals)
}

/// Picks from C, E and G, given out of order.
fn make_arp(index: &[f32]) -> Arp {
    let params = ArpParams {
        input: poly(&[G, C, E]),
        index: poly(index),
        octaves: None,
        gate: None,
        index_gate: None,
        trigger: None,
        sort: true,
    };
    let lanes = arp_derive_lane_count(&params);
    let mut outputs = ArpOutputs::default();
    outputs.set_all_lanes(lanes);
    Arp {
        params,
        outputs,
        state: ArpState::default(),
        lane_state: (0..lanes).map(|_| LaneState::default()).collect(),
        _lane_count: lanes,
        _channels: 1,
        _block_index: Default::default(),
        _connected: Default::default(),
    }
}

fn pick(arp: &mut Arp, index: f32) -> f32 {
    arp.params.index = poly(&[index]);
    arp.update(SR);
    arp.outputs.output.get(0)
}

#[test]
fn index_counts_up_from_the_lowest_note() {
    let mut arp = make_arp(&[0.0]);
    let picks: Vec<f32> = [0.0, 1.0, 2.0, 1.5, 2.99]
        .iter()
        .map(|&i| pick(&mut arp, i))
        .collect();
    assert_eq!(picks, vec![C, E, G, E, G]);
}

#[test]
fn indices_past_either_end_change_octave() {
    let mut arp = make_arp(&[0.0]);
    assert_eq!(pick(&mut arp, 3.0), C + 1.0);
    assert_eq!(pick(&mut arp, 7.0), E + 2.0);
    assert_eq!(pick(&mut arp, -1.0), G - 1.0);
    assert_eq!(pick(&mut arp, -0.5), G - 1.0);
    assert_eq!(pick(&mut arp, -3.0), C - 1.0);
}

#[test]
fn each_index_lane_picks_its_own_note() {
    let mut arp = make_arp(&[0.0, 2.0, 4.0]);
    arp.update(SR);
    let out: Vec<f32> = (0..3).map(|l| arp.outputs.output.get(l)).collect();
    assert_eq!(out, vec![C, G, E + 1.0]);
}

#[test]
fn gate_picks_only_from_held_notes_and_holds_when_released() {
    let mut arp = make_arp(&[0.0]);
    // Lanes hold G, C and E.
    arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
    assert_eq!(pick(&mut arp, 0.0), E);
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
    assert_eq!(pick(&mut arp, 1.0), G);

    arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
    assert_eq!(pick(&mut arp, 0.0), G);
    assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
}

#[test]
fn non_finite_index_holds_the_pitch() {
    let mut arp = make_arp(&[0.0]);
    assert_eq!(pick(&mut arp, 1.0), E);
    assert_eq!(pick(&mut arp, f32::NAN), E);
    assert_eq!(pick(&mut arp, f32::INFINITY), E);
}

fn set_trigger(arp: &mut Arp, v: f32) {
    arp.params.trigger = Some(LaneSum::from_poly(poly(&[v])));
}

#[test]
fn trigger_holds_every_input_between_edges() {
    let mut arp = make_arp(&[0.0]);
    set_trigger(&mut arp, 0.0);
    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    assert_eq!(pick(&mut arp, 1.0), E, "the first sample picks a note");
    assert_eq!(
        arp.outputs.gate.get(0),
        GATE_LOW_VOLTAGE,
        "the gate waits for a trigger"
    );
    set_trigger(&mut arp, 5.0);
    arp.update(SR);
    set_trigger(&mut arp, 0.0);
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);

    assert_eq!(pick(&mut arp, 2.0), E, "index holds");
    arp.params.input = poly(&[G + 1.0, C + 1.0, E + 1.0]);
    arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
    arp.update(SR);
    assert_eq!(arp.outputs.output.get(0), E, "input holds");
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE, "gate holds");

    arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
    arp.params.index = poly(&[1.0]);
    set_trigger(&mut arp, 5.0);
    gates(&mut arp, DIP + 1);
    assert_eq!(
        arp.outputs.output.get(0),
        G + 1.0,
        "an edge reads all three"
    );

    set_trigger(&mut arp, 0.0);
    arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
    arp.update(SR);
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
    set_trigger(&mut arp, 5.0);
    arp.update(SR);
    assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
    assert_eq!(
        arp.outputs.output.get(0),
        G + 1.0,
        "the pitch holds with nothing held"
    );
}

#[test]
fn lanes_a_patch_update_adds_pick_a_note_but_wait_to_gate() {
    let mut arp = make_arp(&[0.0]);
    set_trigger(&mut arp, 5.0);
    arp.update(SR);
    assert_eq!(arp.outputs.output.get(0), C);
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);

    let mut next = make_arp(&[1.0, 1.0, 2.0]);
    set_trigger(&mut next, 5.0);
    std::mem::swap(&mut next.state, &mut arp.state);
    std::mem::swap(&mut next.lane_state[0], &mut arp.lane_state[0]);
    next.update(SR);
    let lanes = |arp: &Arp, port: &PolyOutput| -> Vec<f32> {
        (0..arp.lane_count()).map(|l| port.get(l)).collect()
    };
    assert_eq!(lanes(&next, &next.outputs.output), vec![C, E, G]);
    assert_eq!(
        lanes(&next, &next.outputs.gate),
        vec![GATE_HIGH_VOLTAGE, GATE_LOW_VOLTAGE, GATE_LOW_VOLTAGE],
        "the old lane holds; the new ones wait for a trigger"
    );

    set_trigger(&mut next, 0.0);
    next.update(SR);
    set_trigger(&mut next, 5.0);
    next.update(SR);
    assert_eq!(lanes(&next, &next.outputs.output), vec![E, E, G]);
    assert_eq!(
        lanes(&next, &next.outputs.gate),
        vec![GATE_LOW_VOLTAGE, GATE_HIGH_VOLTAGE, GATE_HIGH_VOLTAGE],
        "the lane that was playing moved, so its gate restarts"
    );
    assert_eq!(gates(&mut next, DIP).last(), Some(&true));
    assert_eq!(lanes(&next, &next.outputs.gate), vec![GATE_HIGH_VOLTAGE; 3]);
}

/// How long the gate drops when `index` moves, in samples.
const DIP: usize = 16;

/// Whether lane 0's gate is high on each of the next `samples` samples.
fn gates(arp: &mut Arp, samples: usize) -> Vec<bool> {
    (0..samples)
        .map(|_| {
            arp.update(SR);
            arp.outputs.gate.get(0) == GATE_HIGH_VOLTAGE
        })
        .collect()
}

/// Low for a whole dip, then high.
fn dip_then_high() -> Vec<bool> {
    let mut dip = vec![false; DIP];
    dip.push(true);
    dip
}

#[test]
fn gate_drops_for_a_moment_when_the_index_moves() {
    let mut arp = make_arp(&[2.0]);
    assert_eq!(gates(&mut arp, 40), vec![true; 40], "no drop to start");

    arp.params.index = poly(&[2.9]);
    assert_eq!(gates(&mut arp, 5), vec![true; 5], "the same whole number");

    arp.params.index = poly(&[1.0]);
    assert_eq!(gates(&mut arp, DIP + 1), dip_then_high());
    assert_eq!(arp.outputs.output.get(0), E);

    arp.params.index = poly(&[f32::NAN]);
    assert_eq!(gates(&mut arp, 5), vec![true; 5]);
    arp.params.index = poly(&[1.0]);
    assert_eq!(gates(&mut arp, 5), vec![true; 5]);
}

#[test]
fn the_gate_drops_for_as_long_at_any_sample_rate() {
    let mut arp = make_arp(&[0.0]);
    arp.update(2.0 * SR);
    arp.params.index = poly(&[1.0]);
    let low = (0..100)
        .filter(|_| {
            arp.update(2.0 * SR);
            arp.outputs.gate.get(0) == GATE_LOW_VOLTAGE
        })
        .count();
    assert_eq!(low, 2 * DIP);
}

#[test]
fn a_fast_index_still_lets_the_gate_rise() {
    let mut arp = make_arp(&[0.0]);
    let highs = (0..1000)
        .filter(|&i| {
            pick(&mut arp, i as f32);
            arp.outputs.gate.get(0) == GATE_HIGH_VOLTAGE
        })
        .count();
    assert_eq!(highs, 1000_usize.div_ceil(DIP + 1));
}

#[test]
fn a_move_while_nothing_is_held_adds_no_drop() {
    let mut arp = make_arp(&[0.0]);
    arp.params.gate = Some(poly(&[5.0]));
    arp.update(SR);
    arp.params.gate = Some(poly(&[0.0]));
    assert_eq!(pick(&mut arp, 1.0), C, "the pitch holds");
    arp.params.gate = Some(poly(&[5.0]));
    assert_eq!(gates(&mut arp, 5), vec![true; 5]);
    assert_eq!(arp.outputs.output.get(0), E);
}

#[test]
fn index_gate_rests_each_lane_and_holds_its_pitch() {
    let mut arp = make_arp(&[0.0, 1.0]);
    arp.params.index_gate = Some(poly(&[5.0, 5.0, 5.0]));
    assert_eq!(arp_derive_lane_count(&arp.params), 2);
    arp.update(SR);

    arp.params.index_gate = Some(poly(&[0.0, 5.0]));
    arp.params.index = poly(&[2.0, 1.0]);
    arp.params.input = poly(&[C + 1.0, E + 1.0, G + 1.0]);
    arp.update(SR);
    assert_eq!(arp.outputs.output.get(0), C, "a resting lane holds");
    assert_eq!(arp.outputs.output.get(1), E + 1.0);
    assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
    assert_eq!(arp.outputs.gate.get(1), GATE_HIGH_VOLTAGE);

    arp.params.index_gate = Some(poly(&[5.0, 5.0]));
    arp.update(SR);
    assert_eq!(
        arp.outputs.output.get(0),
        G + 1.0,
        "the pitch moves with the gate"
    );
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
}

#[test]
fn index_gate_retriggers_repeated_and_legato_steps() {
    let mut arp = make_arp(&[1.0]);
    arp.params.index_gate = Some(poly(&[5.0]));
    assert_eq!(gates(&mut arp, 3), vec![true; 3]);
    arp.params.index_gate = Some(poly(&[0.0]));
    assert_eq!(gates(&mut arp, 3), vec![false; 3]);
    arp.params.index_gate = Some(poly(&[5.0]));
    assert_eq!(gates(&mut arp, 3), vec![true; 3]);

    arp.params.index = poly(&[2.0]);
    assert_eq!(gates(&mut arp, DIP + 1), dip_then_high());
}

#[test]
fn a_resting_index_gate_still_picks_a_first_note() {
    let mut arp = make_arp(&[1.0]);
    arp.params.index_gate = Some(poly(&[0.0]));
    assert_eq!(gates(&mut arp, 1), vec![false]);
    assert_eq!(arp.outputs.output.get(0), E);
}

#[test]
fn index_gate_needs_a_held_note() {
    let mut arp = make_arp(&[1.0]);
    arp.params.index_gate = Some(poly(&[5.0]));
    arp.params.gate = Some(poly(&[0.0]));
    assert_eq!(gates(&mut arp, 3), vec![false; 3]);
}

#[test]
fn a_trigger_restarts_the_gate_only_when_the_index_moved() {
    let mut arp = make_arp(&[0.0]);
    set_trigger(&mut arp, 5.0);
    assert_eq!(gates(&mut arp, 2), vec![true; 2]);

    set_trigger(&mut arp, 0.0);
    arp.params.index = poly(&[2.0]);
    assert_eq!(gates(&mut arp, 2), vec![true; 2], "the index waits");
    set_trigger(&mut arp, 5.0);
    assert_eq!(gates(&mut arp, DIP + 1), dip_then_high());
    assert_eq!(arp.outputs.output.get(0), G);

    set_trigger(&mut arp, 0.0);
    arp.update(SR);
    set_trigger(&mut arp, 5.0);
    assert_eq!(gates(&mut arp, 5), vec![true; 5]);
}

#[test]
fn a_trigger_waits_for_every_note_of_a_chord() {
    let mut arp = make_arp(&[0.0]);
    // Lanes hold G, C and E.
    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    set_trigger(&mut arp, 5.0);
    arp.update(SR);
    set_trigger(&mut arp, 0.0);
    arp.update(SR);

    // C starts another step as the edge lands, moving to D.
    let next = [G, 2.0 / 12.0, E];
    arp.params.input = poly(&next);
    arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
    set_trigger(&mut arp, 5.0);
    for _ in 0..DIP {
        arp.update(SR);
        assert_eq!(arp.outputs.output.get(0), C, "the last note holds");
        assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
    }
    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    assert_eq!(gates(&mut arp, 1), vec![true]);
    assert_eq!(arp.outputs.output.get(0), next[1]);
}

#[test]
fn a_trigger_restarts_the_gate_at_once_while_notes_start() {
    let mut arp = make_arp(&[0.0]);
    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    set_trigger(&mut arp, 5.0);
    arp.update(SR);
    set_trigger(&mut arp, 0.0);
    arp.update(SR);
    arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
    arp.params.index = poly(&[1.0]);
    set_trigger(&mut arp, 5.0);
    assert_eq!(gates(&mut arp, DIP), vec![false; DIP]);
    assert_eq!(arp.outputs.output.get(0), C);
    assert_eq!(gates(&mut arp, 3), vec![true; 3]);
    assert_eq!(arp.outputs.output.get(0), G, "from E and G");
}

#[test]
fn fast_triggers_still_pick_with_a_note_released() {
    let mut arp = make_arp(&[0.0]);
    arp.params.gate = Some(poly(&[5.0, 0.0, 5.0]));
    for i in 0..40 {
        set_trigger(&mut arp, if i % 4 < 2 { 5.0 } else { 0.0 });
        arp.update(SR);
    }
    assert_eq!(arp.outputs.output.get(0), E);
    assert_eq!(arp.outputs.gate.get(0), GATE_HIGH_VOLTAGE);
    arp.params.gate = Some(poly(&[0.0]));
    for i in 0..40 {
        set_trigger(&mut arp, if i % 4 < 2 { 5.0 } else { 0.0 });
        arp.update(SR);
    }
    assert_eq!(arp.outputs.gate.get(0), GATE_LOW_VOLTAGE);
}

#[test]
fn a_trigger_samples_the_index_gate() {
    let mut arp = make_arp(&[0.0]);
    arp.params.index_gate = Some(poly(&[5.0]));
    set_trigger(&mut arp, 5.0);
    arp.update(SR);
    set_trigger(&mut arp, 0.0);
    arp.params.index_gate = Some(poly(&[0.0]));
    assert_eq!(gates(&mut arp, 3), vec![true; 3], "it holds between edges");

    set_trigger(&mut arp, 5.0);
    arp.params.index = poly(&[1.0]);
    assert_eq!(gates(&mut arp, DIP + 1), vec![false; DIP + 1], "a rest");
    assert_eq!(arp.outputs.output.get(0), C);
    arp.params.index_gate = Some(poly(&[5.0]));
    assert_eq!(gates(&mut arp, 3), vec![false; 3], "past the edge's reads");
}

#[test]
fn a_trigger_on_a_pattern_step_plays_it() {
    let mut arp = make_arp(&[0.0]);
    arp.params.index_gate = Some(poly(&[0.0]));
    set_trigger(&mut arp, 5.0);
    assert_eq!(gates(&mut arp, DIP), vec![false; DIP]);
    arp.params.index = poly(&[1.0]);
    arp.params.index_gate = Some(poly(&[5.0]));
    assert_eq!(gates(&mut arp, 3), vec![true; 3]);
    assert_eq!(arp.outputs.output.get(0), E);
}

#[test]
fn unsorted_counts_through_the_notes_in_lane_order() {
    let mut arp = make_arp(&[0.0]);
    arp.params.sort = false;
    // Lanes hold G, C and E.
    let picks: Vec<f32> = [0.0, 1.0, 2.0, 3.0, -1.0]
        .iter()
        .map(|&i| pick(&mut arp, i))
        .collect();
    assert_eq!(picks, vec![G, C, E, G + 1.0, E - 1.0]);

    arp.params.gate = Some(poly(&[0.0, 5.0, 5.0]));
    assert_eq!(
        pick(&mut arp, 0.0),
        C,
        "a released lane drops out of the order"
    );
}

#[test]
fn octaves_loop_the_index_up_and_down() {
    let mut arp = make_arp(&[0.0]);
    arp.params.octaves = Some(poly(&[2.0]));
    let up: Vec<f32> = (0..7).map(|i| pick(&mut arp, i as f32)).collect();
    assert_eq!(up, vec![C, E, G, C + 1.0, E + 1.0, G + 1.0, C]);
    let down: Vec<f32> = (1..8).map(|i| pick(&mut arp, -(i as f32))).collect();
    assert_eq!(
        down,
        vec![
            G - 1.0,
            E - 1.0,
            C - 1.0,
            G - 2.0,
            E - 2.0,
            C - 2.0,
            G - 1.0
        ]
    );
}

#[test]
fn octaves_round_down_and_stay_in_range() {
    let mut arp = make_arp(&[0.0]);
    arp.params.octaves = Some(poly(&[1.9]));
    assert_eq!(pick(&mut arp, 3.0), C, "1.9 loops after one octave");
    arp.params.octaves = Some(poly(&[0.0]));
    assert_eq!(pick(&mut arp, 4.0), E, "below 1 reads as 1");
    arp.params.octaves = Some(poly(&[f32::NAN]));
    assert_eq!(
        pick(&mut arp, 4.0),
        E + 1.0,
        "a non-finite span reads as the most"
    );
    arp.params.octaves = Some(poly(&[1.0]));
    for huge in [1e12, -1e12] {
        let note = pick(&mut arp, huge);
        assert!(
            (C - 1.0..=G).contains(&note),
            "{huge} loops within one octave"
        );
    }
    arp.params.octaves = None;
    assert_eq!(pick(&mut arp, 29.0), G + 9.0, "unset climbs ten octaves");
    assert_eq!(pick(&mut arp, 30.0), C, "then loops");
}
