//! Mini-notation velocity (`c'80`, `[c e]'80`): the notes a mark reaches, and
//! that it travels with each note through the pattern methods.

use modular_pattern::Fraction;
use serde_json::{Value, json};

use super::seq_value::{ParsedPatternPayload, SeqPatternParam, SeqPatternSource};

fn mini(source: &str) -> Value {
    serde_json::to_value(ParsedPatternPayload::parse_for_test(source)).unwrap()
}

fn param(source: Value) -> Result<SeqPatternParam, String> {
    let source: SeqPatternSource = serde_json::from_value(source).expect("wire json parses");
    SeqPatternParam::from_source(source)
}

/// `(semitones above C4, velocity)` of each onset in cycle 0, in time order;
/// simultaneous onsets in ascending pitch.
fn onsets(source: Value) -> Vec<(i64, f32)> {
    let param = param(source).expect("pattern lowers");
    let mut haps = param
        .pattern()
        .unwrap()
        .query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
    haps.retain(|h| h.has_onset() && !h.value.is_rest());
    haps.sort_by(|a, b| {
        a.part.begin.cmp(&b.part.begin).then(
            a.value
                .to_voltage()
                .unwrap()
                .total_cmp(&b.value.to_voltage().unwrap()),
        )
    });
    haps.iter()
        .map(|h| {
            let semitones = (h.value.to_voltage().unwrap() * 12.0).round() as i64;
            (semitones, h.value.velocity())
        })
        .collect()
}

#[test]
fn marks_set_the_velocity_and_unmarked_notes_are_full() {
    assert_eq!(
        onsets(mini("c4'80 e4 g4'40")),
        [(0, 0.8), (4, 1.0), (7, 0.4)]
    );
}

#[test]
fn a_marked_chord_plays_every_tone_at_its_velocity() {
    assert_eq!(onsets(mini("c4:M'60")), [(0, 0.6), (4, 0.6), (7, 0.6)]);
}

#[test]
fn a_mark_on_a_group_reaches_every_note_inside() {
    assert_eq!(
        onsets(mini("[c4,e4,g4]'60")),
        [(0, 0.6), (4, 0.6), (7, 0.6)]
    );
    assert_eq!(
        onsets(mini("[c4 e4]'25*2")),
        [(0, 0.25), (4, 0.25), (0, 0.25), (4, 0.25)]
    );
}

#[test]
fn the_innermost_mark_wins() {
    assert_eq!(onsets(mini("[c4'90 e4]'50")), [(0, 0.9), (4, 0.5)]);
    assert_eq!(
        onsets(mini("[[c4 e4]'70 g4]'30")),
        [(0, 0.7), (4, 0.7), (7, 0.3)]
    );
}

#[test]
fn a_marked_alternation_marks_each_cycles_note() {
    let param = param(mini("<c4 c4'90>'30")).unwrap();
    let velocities: Vec<f32> = (0..2)
        .map(|cycle| {
            let haps = param.pattern().unwrap().query_arc(
                Fraction::from_integer(cycle),
                Fraction::from_integer(cycle + 1),
            );
            haps[0].value.velocity()
        })
        .collect();
    assert_eq!(velocities, [0.3, 0.9]);
}

#[test]
fn a_marked_atom_keeps_its_velocity_through_modifiers() {
    assert_eq!(onsets(mini("c4'80*2")), [(0, 0.8), (0, 0.8)]);
    assert_eq!(onsets(mini("c4'30(3,8)")), [(0, 0.3), (0, 0.3), (0, 0.3)]);
}

#[test]
fn a_marked_slowcat_keeps_each_cycles_mark() {
    let param = param(mini("<c4'90 c4'30>")).unwrap();
    let velocities: Vec<f32> = (0..2)
        .map(|cycle| {
            let haps = param.pattern().unwrap().query_arc(
                Fraction::from_integer(cycle),
                Fraction::from_integer(cycle + 1),
            );
            haps[0].value.velocity()
        })
        .collect();
    assert_eq!(velocities, [0.9, 0.3]);
}

#[test]
fn trans_keeps_the_notes_velocity() {
    let source = json!({
        "__kind": "TransPattern",
        "pattern": mini("c4'70 c4"),
        "rhs": mini("2"),
        "mode": "in",
    });
    assert_eq!(onsets(source), [(2, 0.7), (2, 1.0)]);
}

#[test]
fn scale_and_trans_keep_the_degrees_velocity() {
    let scaled = json!({
        "__kind": "ScalePattern",
        "pattern": mini("0'70 1"),
        "scale": "c(maj)",
    });
    let source = json!({
        "__kind": "TransPattern",
        "pattern": scaled,
        "rhs": mini("1"),
        "mode": "in",
    });
    assert_eq!(onsets(source), [(2, 0.7), (4, 1.0)]);
}

#[test]
fn struct_keeps_the_values_velocity() {
    let source = json!({
        "__kind": "StructPattern",
        "pattern": mini("c4'40"),
        "bool_pattern": mini("x ~ x x"),
    });
    assert_eq!(onsets(source), [(0, 0.4), (0, 0.4), (0, 0.4)]);
}

#[test]
fn velocity_is_rejected_where_nothing_plays_it() {
    let trans = json!({
        "__kind": "TransPattern",
        "pattern": mini("c4"),
        "rhs": mini("2'50"),
        "mode": "in",
    });
    let err = param(trans).expect_err("a semitone offset has no velocity");
    assert!(err.contains("velocity"), "{err}");

    let structure = json!({
        "__kind": "StructPattern",
        "pattern": mini("c4"),
        "bool_pattern": mini("x'50 x"),
    });
    assert!(param(structure).is_err());

    let grouped = json!({
        "__kind": "StructPattern",
        "pattern": mini("c4"),
        "bool_pattern": mini("[x x]'50"),
    });
    assert!(param(grouped).is_err());
}

#[test]
fn any_value_in_range_is_exact_including_decimals() {
    let got = onsets(mini(
        "[c4'37 c4'62.5 c4'0 c4'1 c4'99.9 c4'100 c4'.5 c4'33.333]",
    ));
    let expected = [0.37, 0.625, 0.0, 0.01, 0.999, 1.0, 0.005, 0.33333];
    assert_eq!(got.len(), expected.len());
    for ((_, actual), expected) in got.iter().zip(expected) {
        assert!(
            (actual - expected).abs() < 1e-6,
            "velocity {actual}, expected {expected}"
        );
    }
}
