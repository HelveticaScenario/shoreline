//! `$grid` steps: a `<steps>*N` string plays as that mini-notation, each
//! comma voice looping at its own length, and note-mode steps sound no more
//! notes at once than their lanes.

use modular_pattern::Fraction;
use serde_json::json;

use super::seq_value::{ParsedPatternPayload, SeqPatternParam, SeqPatternSource};

fn steps_wire(source: &str) -> serde_json::Value {
    let parsed = ParsedPatternPayload::parse_for_test(source);
    json!({
        "__kind": "StepPattern",
        "ast": parsed.ast,
        "source": parsed.source,
        "all_spans": parsed.all_spans,
    })
}

fn steps(source: &str) -> SeqPatternParam {
    let source: SeqPatternSource =
        serde_json::from_value(steps_wire(source)).expect("wire json parses");
    assert!(matches!(source, SeqPatternSource::Steps(_)));
    SeqPatternParam::from_source(source).expect("steps lower")
}

/// Steps read as degrees of `scale`, as a `$grid` with a scale plays them.
fn scaled_steps(source: &str, scale: &str) -> SeqPatternParam {
    let wire = json!({
        "__kind": "ScalePattern",
        "pattern": steps_wire(source),
        "scale": scale,
    });
    let source: SeqPatternSource = serde_json::from_value(wire).expect("wire json parses");
    SeqPatternParam::from_source(source).expect("scaled steps lower")
}

/// Steps sampled at the onsets of `structure`, as a `$grid` with a struct
/// plays them.
fn structured_steps(source: &str, structure: &str) -> SeqPatternParam {
    let wire = json!({
        "__kind": "StructPattern",
        "pattern": steps_wire(source),
        "bool_pattern": ParsedPatternPayload::parse_for_test(structure),
    });
    let source: SeqPatternSource = serde_json::from_value(wire).expect("wire json parses");
    SeqPatternParam::from_source(source).expect("structured steps lower")
}

fn plain(source: &str) -> SeqPatternParam {
    SeqPatternParam::from_source(SeqPatternSource::Single(
        ParsedPatternPayload::parse_for_test(source),
    ))
    .expect("pattern lowers")
}

/// `(begin, end, volts, onset)` of every sounding hap over `cycles`, in order.
fn haps(param: &SeqPatternParam, cycles: i64) -> Vec<(Fraction, Fraction, f64, bool)> {
    let mut haps: Vec<_> = param
        .pattern()
        .unwrap()
        .query_arc(Fraction::from_integer(0), Fraction::from_integer(cycles))
        .into_iter()
        .filter_map(|h| {
            let volts = h.value.to_voltage()?;
            let onset = h.has_onset();
            Some((h.part.begin.clone(), h.part.end.clone(), volts, onset))
        })
        .collect();
    haps.sort_by(|a, b| a.0.cmp(&b.0).then(a.2.total_cmp(&b.2)));
    haps
}

#[test]
fn steps_play_as_the_same_mini_notation_in_a_pattern() {
    for source in [
        "<c3 ~ e3 g3>*16",
        "<c3 <e3 g3> ~>*3",
        "<c3@2 e3 ~>*8",
        "<[c3,e3] ~ g3>*16",
        "<c3>*16",
    ] {
        assert_eq!(haps(&steps(source), 4), haps(&plain(source), 4), "{source}");
    }
}

#[test]
fn each_voice_loops_at_its_own_length() {
    assert_eq!(
        haps(&steps("<c3 ~ e3, g3 ~ ~ b3 ~>*16"), 4),
        haps(&plain("[<c3 ~ e3>*16, <g3 ~ ~ b3 ~>*16]"), 4),
    );
}

#[test]
fn a_tie_holds_its_note_through_the_next_step() {
    let held = haps(&steps("<c3@2 e3 ~>*4"), 1);
    assert_eq!(
        (held[0].0.clone(), held[0].1.clone()),
        (Fraction::from_integer(0), Fraction::new(2, 4))
    );
}

#[test]
fn empty_steps_play_nothing() {
    for source in ["", "  "] {
        assert!(haps(&steps(source), 4).is_empty(), "{source:?}");
    }
}

fn overflow(source: &str, lanes: usize) -> Option<String> {
    let mut param = steps(&format!("<{source}>*4"));
    param.bake(0.0, 8.0);
    param.steps_overflow_err(lanes)
}

#[test]
fn note_steps_may_sound_no_more_notes_at_once_than_their_lanes() {
    assert_eq!(
        overflow("[c3,e3,g3] ~ c3 ~", 1).as_deref(),
        Some(
            "3 notes sound at once in `<[»c3«,»e3«,»g3«] ~ c3 ~>*»4«`, but this `$grid` has 1 lane: \
             set `{ lanes: 3 }`"
        )
    );
    assert_eq!(overflow("[c3,e3,g3] ~ c3 ~", 3), None);
    assert_eq!(overflow("c3 e3 g3 ~", 1), None);
}

#[test]
fn a_tie_counts_against_the_lanes_while_it_holds() {
    assert!(overflow("c3@2 ~ ~, ~ e3 ~ ~", 1).is_some());
    assert_eq!(overflow("c3 ~ ~ ~, ~ e3 ~ ~", 1), None);
}

#[test]
fn a_chord_counts_its_tones_in_every_loop() {
    assert!(overflow("c3:M7 ~", 3).is_some());
    assert_eq!(overflow("c3:M7 ~", 4), None);
    assert!(
        overflow("c3 <~ [c3,e3]> ~", 1).is_some(),
        "the stack plays on the second loop"
    );
}

#[test]
fn steps_in_a_scale_play_its_degrees_and_check_their_lanes() {
    assert_eq!(
        haps(&scaled_steps("<0 2 4 1+>*4", "c(minor)"), 1),
        haps(&plain("<c4 eb4 g4 eb4>*4"), 1),
    );
    let mut param = scaled_steps("<[0,2,4] ~>*4", "c(minor)");
    param.bake(0.0, 8.0);
    assert!(param.steps_overflow_err(1).is_some());
    assert_eq!(param.steps_overflow_err(3), None);
}

#[test]
fn only_note_steps_check_their_lanes() {
    let mut param = plain("[c3,e3,g3]");
    param.bake(0.0, 1.0);
    assert_eq!(param.steps_overflow_err(1), None);
}

#[test]
fn a_rest_starting_with_notes_leaves_them_counted() {
    assert!(overflow("[c3,e3,~] ~ ~ ~", 1).is_some());
    assert!(overflow("c3 ~, e3 ~, ~ ~", 1).is_some());
}

#[test]
fn the_error_quotes_the_most_notes_sounding_together() {
    assert_eq!(
        overflow("[c3,e3] ~ [c3,e3,g3] ~", 1).as_deref(),
        Some(
            "3 notes sound at once in `<[c3,e3] ~ [»c3«,»e3«,»g3«] ~>*»4«`, but this `$grid` has 1 lane: set `{ lanes: 3 }`"
        )
    );
}

#[test]
fn more_notes_than_a_grid_plays_ask_for_fewer() {
    let message = overflow(&format!("[{}]", ["c3"; 65].join(",")), 1).unwrap();
    assert!(
        message.ends_with("a `$grid` plays at most 64, so play fewer notes together"),
        "{message}"
    );
}

#[test]
fn a_struct_samples_the_steps_at_its_onsets_and_checks_their_lanes() {
    assert_eq!(
        haps(&structured_steps("<c3 e3 g3 b3>*4", "<x ~ x ~>*4"), 1),
        haps(&plain("c3 ~ g3 ~"), 1),
    );
    let mut param = structured_steps("<[c3,e3] ~>*2", "<x x>*4");
    param.bake(0.0, 4.0);
    assert!(param.steps_overflow_err(1).is_some());
    assert_eq!(param.steps_overflow_err(2), None);
}

#[test]
fn steps_played_late_hold_their_last_note_into_the_start() {
    let mut wire = steps_wire("<c3@2 e3 ~>*4");
    wire["late"] = json!([3, 4]);
    let source: SeqPatternSource = serde_json::from_value(wire).expect("wire json parses");
    let param = SeqPatternParam::from_source(source).expect("steps lower");
    let quarter = |n| Fraction::new(n, 4);
    let c3 = plain("c3");
    let c3_volts = haps(&c3, 1)[0].2;
    let played: Vec<_> = haps(&param, 1);
    assert_eq!(
        played,
        vec![
            (quarter(0), quarter(1), c3_volts, false),
            (quarter(1), quarter(2), haps(&plain("e3"), 1)[0].2, true),
            (quarter(3), quarter(4), c3_volts, true),
        ]
    );
}
