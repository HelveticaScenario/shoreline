//! Strudel parity for `combine_sp`.
//!
//! `sp_combine_strudel.json` holds the first-cycle haps strudel
//! (`@strudel/core` and `@strudel/mini` 1.2.5) gives for a chain of
//! `lhs._op<Mode>(rhs, add | sub)` calls: every alignment mode against
//! every grammar construct on each side, plus two-step chains like
//! `$(...).scale(...).trans(rhs1).trans(rhs2)`.
//!
//! Each row's chain is folded through `combine_sp` and its first cycle
//! must match strudel hap for hap as a multiset of (part, whole, value).
//! Strudel's mini-notation leaves rests out of a query, so `Rest` haps
//! are dropped before comparing.

use std::fs;
use std::path::PathBuf;

use modular_pattern::interval_value::IntervalValue;
use modular_pattern::sp_combine::{SpAlignmentMode, combine_sp};
use modular_pattern::{Fraction, Pattern, mini};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct Row {
    lhs: String,
    /// `(op, mode, rhs)` per step, applied in order.
    steps: Vec<(String, String, String)>,
    /// `"part"`, `"part of whole"`, then ` = value`; a span is `begin..end`.
    haps: Vec<String>,
}

/// `(part, whole, value)`, with each span as `[[begin], [end]]` fractions.
type Hap = ([[i64; 2]; 2], Option<[[i64; 2]; 2]>, i32);

fn fixture_path() -> PathBuf {
    [
        env!("CARGO_MANIFEST_DIR"),
        "src",
        "__fixtures__",
        "sp_combine_strudel.json",
    ]
    .iter()
    .collect()
}

fn degree_op(op: &str) -> fn(&IntervalValue, &IntervalValue) -> IntervalValue {
    fn add(a: &IntervalValue, b: &IntervalValue) -> IntervalValue {
        degrees(a, b, |a, b| a + b)
    }
    fn sub(a: &IntervalValue, b: &IntervalValue) -> IntervalValue {
        degrees(a, b, |a, b| a - b)
    }
    match op {
        "add" => add,
        "sub" => sub,
        other => panic!("unknown op: {other}"),
    }
}

fn degrees(a: &IntervalValue, b: &IntervalValue, f: fn(i32, i32) -> i32) -> IntervalValue {
    match (a, b) {
        (IntervalValue::Degree { degree: da, .. }, IntervalValue::Degree { degree: db, .. }) => {
            IntervalValue::Degree {
                degree: f(*da, *db),
                semitones: 0,
                velocity: None,
            }
        }
        _ => IntervalValue::Rest,
    }
}

fn parse_mode(s: &str) -> SpAlignmentMode {
    match s {
        "in" => SpAlignmentMode::In,
        "out" => SpAlignmentMode::Out,
        "mix" => SpAlignmentMode::Mix,
        "squeeze" => SpAlignmentMode::Squeeze,
        "squeezeout" => SpAlignmentMode::SqueezeOut,
        "reset" => SpAlignmentMode::Reset,
        "restart" => SpAlignmentMode::Restart,
        other => panic!("unknown mode: {other}"),
    }
}

fn parse_pattern(source: &str) -> Pattern<IntervalValue> {
    let ast =
        mini::parse_ast(source).unwrap_or_else(|e| panic!("parse error for `{source}`: {e:?}"));
    mini::convert::<IntervalValue>(&ast)
        .unwrap_or_else(|e| panic!("convert error for `{source}`: {e:?}"))
}

fn parse_frac(s: &str) -> [i64; 2] {
    let (n, d) = s.split_once('/').unwrap_or((s, "1"));
    [n.parse().unwrap(), d.parse().unwrap()]
}

fn parse_span(s: &str) -> [[i64; 2]; 2] {
    let (begin, end) = s.split_once("..").unwrap();
    [parse_frac(begin), parse_frac(end)]
}

fn parse_hap(s: &str) -> Hap {
    let (spans, value) = s.split_once(" = ").unwrap();
    let (part, whole) = match spans.split_once(" of ") {
        Some((part, whole)) => (part, Some(parse_span(whole))),
        None => (spans, None),
    };
    (parse_span(part), whole, value.parse().unwrap())
}

fn frac_pair(f: &Fraction) -> [i64; 2] {
    [f.numer(), f.denom()]
}

fn first_cycle(pat: &Pattern<IntervalValue>) -> Vec<Hap> {
    let mut haps: Vec<Hap> = pat
        .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
        .iter()
        .filter_map(|h| match h.value {
            IntervalValue::Degree { degree, .. } => Some((
                [frac_pair(&h.part.begin), frac_pair(&h.part.end)],
                h.whole
                    .as_ref()
                    .map(|w| [frac_pair(&w.begin), frac_pair(&w.end)]),
                degree,
            )),
            IntervalValue::Rest => None,
        })
        .collect();
    haps.sort();
    haps
}

#[test]
fn combine_sp_matches_strudel() {
    let path = fixture_path();
    let text =
        fs::read_to_string(&path).unwrap_or_else(|e| panic!("missing fixture at {path:?}: {e}"));
    let rows: Vec<Row> = serde_json::from_str(&text).expect("fixture must parse as Row[]");
    assert!(!rows.is_empty(), "fixture has no rows");

    let mut failures = Vec::new();
    for row in &rows {
        let mut pattern = parse_pattern(&row.lhs);
        let mut chain = format!("{:?}", row.lhs);
        for (op, mode, rhs) in &row.steps {
            pattern = combine_sp(
                &pattern,
                &parse_pattern(rhs),
                parse_mode(mode),
                degree_op(op),
            );
            chain.push_str(&format!(".{op}.{mode}({rhs:?})"));
        }
        let actual = first_cycle(&pattern);
        let mut expected: Vec<Hap> = row.haps.iter().map(|h| parse_hap(h)).collect();
        expected.sort();
        if actual != expected {
            failures.push(format!(
                "{chain}\n  strudel: {expected:?}\n  actual:  {actual:?}"
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} chains differ from strudel:\n\n{}",
        failures.len(),
        rows.len(),
        failures.join("\n\n"),
    );
}
