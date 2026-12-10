//! `$grid` steps: a step string at N steps per cycle plays as `<steps>*N`,
//! each comma voice looping at its own length, and note-mode steps sound no
//! more notes at once than their lanes.

use modular_pattern::Fraction;
use serde_json::json;

use super::seq_value::{ParsedPatternPayload, SeqPatternParam, SeqPatternSource};

fn steps(source: &str, steps_per_cycle: u32) -> SeqPatternParam {
    let parsed = ParsedPatternPayload::parse_for_test(source);
    let wire = json!({
        "__kind": "StepPattern",
        "ast": parsed.ast,
        "source": parsed.source,
        "all_spans": parsed.all_spans,
        "steps_per_cycle": steps_per_cycle,
    });
    let source: SeqPatternSource = serde_json::from_value(wire).expect("wire json parses");
    assert!(matches!(source, SeqPatternSource::Steps(_)));
    SeqPatternParam::from_source(source).expect("steps lower")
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
fn steps_play_as_a_looped_alternation_sped_to_the_steps_per_cycle() {
    for (source, looped) in [
        ("c3 ~ e3 g3", "<c3 ~ e3 g3>"),
        ("c3 <e3 g3> ~", "<c3 <e3 g3> ~>"),
        ("c3@2 e3 ~", "<c3@2 e3 ~>"),
        ("[c3,e3] ~ g3", "<[c3,e3] ~ g3>"),
        ("c3", "<c3>"),
    ] {
        for n in [16, 8, 3] {
            assert_eq!(
                haps(&steps(source, n), 4),
                haps(&plain(&format!("{looped}*{n}")), 4),
                "{source} at {n} steps per cycle"
            );
        }
    }
}

#[test]
fn each_voice_loops_at_its_own_length() {
    assert_eq!(
        haps(&steps("c3 ~ e3, g3 ~ ~ b3 ~", 16), 4),
        haps(&plain("[<c3 ~ e3>*16, <g3 ~ ~ b3 ~>*16]"), 4),
    );
}

#[test]
fn a_tie_holds_its_note_through_the_next_step() {
    let held = haps(&steps("c3@2 e3 ~", 4), 1);
    assert_eq!(
        (held[0].0.clone(), held[0].1.clone()),
        (Fraction::from_integer(0), Fraction::new(2, 4))
    );
}

#[test]
fn empty_steps_play_nothing() {
    for source in ["", "  "] {
        assert!(haps(&steps(source, 16), 4).is_empty(), "{source:?}");
    }
}

fn overflow(source: &str, lanes: usize) -> Option<String> {
    let mut param = steps(source, 4);
    param.bake(0.0, 8.0);
    param.steps_overflow_err(lanes)
}

#[test]
fn note_steps_may_sound_no_more_notes_at_once_than_their_lanes() {
    assert_eq!(
        overflow("[c3,e3,g3] ~ c3 ~", 1).as_deref(),
        Some(
            "3 notes sound at once in `[»c3«,»e3«,»g3«] ~ c3 ~`, but this `$grid` has 1 lane: \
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
            "3 notes sound at once in `[c3,e3] ~ [»c3«,»e3«,»g3«] ~`, but this `$grid` has 1 lane: set `{ lanes: 3 }`"
        )
    );
}

#[test]
fn more_notes_than_a_grid_plays_ask_for_fewer() {
    let chord = "[c3,d3,e3,f3,g3,a3,b3,c4,d4]";
    let message = overflow(&format!("{chord}, {chord}"), 1).unwrap();
    assert!(
        message.ends_with("a `$grid` plays at most 16, so play fewer notes together"),
        "{message}"
    );
}
