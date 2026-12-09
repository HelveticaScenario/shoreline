use super::*;
use modular_runtime::types::{OutputStruct, Signal};

const SR: f32 = 48000.0;

/// C, E and G, given out of order: the arp sorts them.
const CHORD: [f32; 3] = [7.0 / 12.0, 0.0, 4.0 / 12.0];
const C: f32 = 0.0;
const E: f32 = 4.0 / 12.0;
const G: f32 = 7.0 / 12.0;

fn volts(v: f32) -> PolySignal {
    PolySignal::mono(Signal::Volts(v))
}

fn poly(values: &[f32]) -> PolySignal {
    let signals: Vec<Signal> = values.iter().map(|&v| Signal::Volts(v)).collect();
    PolySignal::poly(&signals)
}

fn make_arp(notes: &[f32], mode: ArpMode, octaves: u32) -> Arp {
    let params = ArpParams {
        input: poly(notes),
        next: LaneSum::from_poly(volts(0.0)),
        mode,
        octaves,
        gate: None,
        reset: None,
        seed: 0,
    };
    let lanes = arp_derive_lane_count(&params);
    let mut outputs = ArpOutputs::default();
    outputs.set_all_lanes(lanes);
    let mut arp = Arp {
        params,
        outputs,
        state: ArpState::default(),
        _lane_count: lanes,
        _channels: 1,
        _block_index: Default::default(),
        _connected: Default::default(),
    };
    arp.update(SR);
    arp
}

fn set_next(arp: &mut Arp, v: f32) {
    arp.params.next = LaneSum::from_poly(volts(v));
}

fn set_reset(arp: &mut Arp, v: f32) {
    arp.params.reset = Some(LaneSum::from_poly(volts(v)));
}

fn pitch(arp: &Arp) -> f32 {
    arp.outputs.output.get(0)
}

fn gate(arp: &Arp) -> f32 {
    arp.outputs.gate.get(0)
}

/// Fires `next` once and returns the note it plays.
fn step(arp: &mut Arp) -> f32 {
    set_next(arp, 5.0);
    arp.update(SR);
    let played = pitch(arp);
    set_next(arp, 0.0);
    arp.update(SR);
    assert_eq!(pitch(arp), played, "the note holds between triggers");
    played
}

fn play(arp: &mut Arp, steps: usize) -> Vec<f32> {
    (0..steps).map(|_| step(arp)).collect()
}

fn pattern(mode: ArpMode, steps: usize) -> Vec<f32> {
    play(&mut make_arp(&CHORD, mode, 1), steps)
}

#[test]
fn directions_play_in_order() {
    let cases = [
        (ArpMode::Up, vec![C, E, G, C, E, G]),
        (ArpMode::Down, vec![G, E, C, G, E, C]),
        (ArpMode::UpDown, vec![C, E, G, E, C, E, G, E]),
        (ArpMode::UpAndDown, vec![C, E, G, G, E, C, C, E]),
        (ArpMode::DownUp, vec![G, E, C, E, G, E, C, E]),
        (ArpMode::DownAndUp, vec![G, E, C, C, E, G, G, E]),
        (ArpMode::Converge, vec![C, G, E, C, G, E]),
        (ArpMode::Diverge, vec![E, G, C, E, G, C]),
    ];
    for (mode, expected) in cases {
        assert_eq!(pattern(mode, expected.len()), expected, "{mode:?}");
    }
}

#[test]
fn converge_and_diverge_alternate_ends() {
    let notes = [0.0, 0.1, 0.2, 0.3];
    let converge = play(&mut make_arp(&notes, ArpMode::Converge, 1), 4);
    assert_eq!(converge, vec![0.0, 0.3, 0.1, 0.2]);
    let diverge = play(&mut make_arp(&notes, ArpMode::Diverge, 1), 4);
    assert_eq!(diverge, vec![0.2, 0.1, 0.3, 0.0]);
}

#[test]
fn turnarounds_with_one_note_repeat_it() {
    for mode in [
        ArpMode::UpDown,
        ArpMode::UpAndDown,
        ArpMode::DownUp,
        ArpMode::Diverge,
    ] {
        assert_eq!(
            play(&mut make_arp(&[0.5], mode, 1), 3),
            vec![0.5; 3],
            "{mode:?}"
        );
    }
}

#[test]
fn octaves_repeat_the_notes_higher() {
    let up = play(&mut make_arp(&CHORD, ArpMode::Up, 2), 7);
    assert_eq!(up, vec![C, E, G, C + 1.0, E + 1.0, G + 1.0, C]);
    let down = play(&mut make_arp(&CHORD, ArpMode::Down, 3), 2);
    assert_eq!(down, vec![G + 2.0, E + 2.0]);
}

#[test]
fn output_shows_the_first_note_before_the_first_trigger() {
    assert_eq!(pitch(&make_arp(&CHORD, ArpMode::Up, 1)), C);
    assert_eq!(pitch(&make_arp(&CHORD, ArpMode::Down, 2)), G + 1.0);
    assert_eq!(pitch(&make_arp(&CHORD, ArpMode::Diverge, 1)), E);
}

#[test]
fn reset_returns_to_the_first_step() {
    let mut arp = make_arp(&CHORD, ArpMode::Up, 1);
    play(&mut arp, 2);
    set_reset(&mut arp, 5.0);
    arp.update(SR);
    assert_eq!(pitch(&arp), C, "the output shows the first note again");
    set_reset(&mut arp, 0.0);
    assert_eq!(play(&mut arp, 2), vec![C, E]);
}

#[test]
fn reset_on_a_step_plays_the_first_note() {
    let mut arp = make_arp(&CHORD, ArpMode::Up, 1);
    play(&mut arp, 2);
    set_reset(&mut arp, 5.0);
    assert_eq!(step(&mut arp), C);
    set_reset(&mut arp, 0.0);
    assert_eq!(step(&mut arp), E);
}

#[test]
fn gate_plays_only_held_notes() {
    let mut arp = make_arp(&CHORD, ArpMode::Up, 1);
    // Lanes hold G, C and E.
    arp.params.gate = Some(poly(&[5.0, 5.0, 0.0]));
    assert_eq!(play(&mut arp, 4), vec![C, G, C, G]);
    assert_eq!(gate(&arp), GATE_HIGH_VOLTAGE);
}

#[test]
fn releasing_every_note_holds_the_pitch_and_the_pattern() {
    let mut arp = make_arp(&CHORD, ArpMode::Up, 1);
    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    assert_eq!(play(&mut arp, 2), vec![C, E]);

    arp.params.gate = Some(poly(&[0.0, 0.0, 0.0]));
    assert_eq!(step(&mut arp), E, "the pitch holds with nothing held");
    assert_eq!(gate(&arp), GATE_LOW_VOLTAGE);

    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    arp.update(SR);
    assert_eq!(gate(&arp), GATE_HIGH_VOLTAGE);
    assert_eq!(
        play(&mut arp, 2),
        vec![G, C],
        "the pattern carries on where it stopped"
    );
}

#[test]
fn notes_added_mid_pattern_join_it() {
    let mut arp = make_arp(&CHORD, ArpMode::Up, 1);
    arp.params.gate = Some(poly(&[0.0, 5.0, 0.0]));
    assert_eq!(step(&mut arp), C);
    arp.params.gate = Some(poly(&[5.0, 5.0, 5.0]));
    assert_eq!(play(&mut arp, 3), vec![E, G, C]);
}

#[test]
fn random_is_repeatable_from_its_seed() {
    let notes = [0.0, 0.1, 0.2, 0.3, 0.4];
    for mode in [ArpMode::Random, ArpMode::RandomOther] {
        let a = play(&mut make_arp(&notes, mode, 1), 64);
        let b = play(&mut make_arp(&notes, mode, 1), 64);
        assert_eq!(a, b, "{mode:?}");

        let mut other = make_arp(&notes, mode, 1);
        other.params.seed = 9;
        assert_ne!(
            play(&mut other, 64),
            a,
            "{mode:?}: another seed plays another sequence"
        );

        let mut reset = make_arp(&notes, mode, 1);
        play(&mut reset, 10);
        set_reset(&mut reset, 5.0);
        reset.update(SR);
        set_reset(&mut reset, 0.0);
        assert_eq!(
            play(&mut reset, 64),
            a,
            "{mode:?}: reset restarts the sequence"
        );
    }
}

#[test]
fn random_reaches_every_note() {
    let notes = [0.0, 0.1, 0.2, 0.3];
    for mode in [ArpMode::Random, ArpMode::RandomOther] {
        let played = play(&mut make_arp(&notes, mode, 2), 400);
        for index in 0..8 {
            let note = notes[index % 4] + (index / 4) as f32;
            assert!(played.contains(&note), "{mode:?} never plays {note}");
        }
    }
}

#[test]
fn random_repeats_notes_and_random_other_never_does() {
    let notes = [0.0, 0.1, 0.2];
    let random = play(&mut make_arp(&notes, ArpMode::Random, 1), 200);
    assert!(random.windows(2).any(|w| w[0] == w[1]));
    let other = play(&mut make_arp(&notes, ArpMode::RandomOther, 1), 200);
    assert!(other.windows(2).all(|w| w[0] != w[1]));
}
