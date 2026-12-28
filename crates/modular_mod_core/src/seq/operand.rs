//! The value domains of a pattern method's pattern arguments: `.struct`'s
//! on/off steps, the numbers of `.fast`, `.slow`, `.beat` and `.glide`,
//! `.trans`'s offsets and `.shift`'s volts.
//!
//! An argument is any pattern a patch can build, so each of these is a
//! [`Domain`] and the timing wrappers lower in it as they do for notes.

use modular_pattern::Fraction;
use modular_pattern::mini::{
    self,
    ast::AtomValue,
    convert::{ALTERED_OUTSIDE_SCALE_ERR, ConvertError},
};

use super::interval_value::IntervalValue;
use super::lower::{Domain, Lowered, lower_in, lower_shift, lower_trans, parse_source};
use super::seq_value::{
    ParsedPatternPayload, SeqPatternSource, SeqValue, ShiftPatternPayload, TransPatternPayload,
};

/// `.struct` steps. A bare pattern's `0` is an off step. A pitched pattern (one
/// with `.scale`, `.trans`, `.shift`, `.glide` or `.kit`) plays notes, whose `0`
/// is a degree or a pitch, so each of its notes is an on step.
impl Domain for bool {
    fn lower(source: SeqPatternSource) -> Lowered<Self> {
        match source {
            SeqPatternSource::Scale(_)
            | SeqPatternSource::Trans(_)
            | SeqPatternSource::Shift(_)
            | SeqPatternSource::Glide(_)
            | SeqPatternSource::Kit(_) => {
                let (notes, per_source) = SeqValue::lower(source)?;
                Ok((notes.fmap(|note| !note.is_rest()), per_source))
            }
            _ => lower_in(source),
        }
    }

    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<bool>(payload)
    }

    fn rest() -> Option<Self> {
        Some(false)
    }
}

/// An atom of a `.fast`, `.slow`, `.beat`, `.glide` or `.shift` argument: a plain
/// number, and no other value that could be read as one.
#[derive(Clone, Copy, Debug)]
struct Number(f64);

impl mini::FromMiniAtom for Number {
    fn from_atom(atom: &AtomValue) -> Result<Self, ConvertError> {
        match atom {
            AtomValue::Number(n) => Ok(Number(*n)),
            AtomValue::Word(word) => Err(ConvertError::KitWord(word.clone())),
            AtomValue::Altered { .. } => Err(ConvertError::InvalidAtom(
                ALTERED_OUTSIDE_SCALE_ERR.to_string(),
            )),
            AtomValue::Hz(_)
            | AtomValue::Note { .. }
            | AtomValue::Chord { .. }
            | AtomValue::Scale { .. }
            | AtomValue::Kit(_)
            | AtomValue::Truthy => Err(ConvertError::InvalidAtom(NUMBERS_ONLY_ERR.to_string())),
        }
    }

    fn combine_with_head(_head_atoms: &[AtomValue], _tail: &Self) -> Result<Self, ConvertError> {
        Err(ConvertError::ListNotSupported)
    }
}

const NUMBERS_ONLY_ERR: &str = ".fast, .slow, .beat, .glide and .shift take numbers, so notes, chords, Hz values and `x` \
     are not allowed in their patterns";

/// The numbers of a `.fast`, `.slow`, `.beat` or `.glide` argument.
impl Domain for Fraction {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        let (numbers, per_source) = parse_source::<Number>(payload)?;
        Ok((numbers.fmap(|n| Fraction::from(n.0)), per_source))
    }

    fn rest() -> Option<Self> {
        None
    }
}

/// The volts, or rest, of a `.shift` argument.
#[derive(Clone, Copy, Debug)]
pub(super) enum VoltsValue {
    Volts(f64),
    Rest,
}

impl From<f64> for VoltsValue {
    fn from(volts: f64) -> Self {
        VoltsValue::Volts(volts)
    }
}

impl VoltsValue {
    fn shifted(&self, by: f64) -> Self {
        match self {
            VoltsValue::Volts(volts) => VoltsValue::Volts(volts + by),
            VoltsValue::Rest => VoltsValue::Rest,
        }
    }
}

impl mini::FromMiniAtom for VoltsValue {
    fn from_atom(atom: &AtomValue) -> Result<Self, ConvertError> {
        Number::from_atom(atom).map(|n| VoltsValue::Volts(n.0))
    }

    fn combine_with_head(_head_atoms: &[AtomValue], _tail: &Self) -> Result<Self, ConvertError> {
        Err(ConvertError::ListNotSupported)
    }

    fn rest_value() -> Option<Self> {
        Some(VoltsValue::Rest)
    }

    fn supports_rest() -> bool {
        true
    }
}

impl Domain for VoltsValue {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<VoltsValue>(payload)
    }

    fn shift(payload: ShiftPatternPayload) -> Lowered<Self> {
        lower_shift(payload, VoltsValue::shifted, VoltsValue::Rest)
    }

    fn rest() -> Option<Self> {
        Some(VoltsValue::Rest)
    }
}

/// The degrees added by `.trans` to a scale pattern.
impl Domain for IntervalValue {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<IntervalValue>(payload)
    }

    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        lower_trans(payload, |offset, step| match (offset, step) {
            (
                IntervalValue::Degree {
                    degree,
                    semitones,
                    velocity,
                },
                IntervalValue::Degree {
                    degree: step,
                    semitones: shift,
                    ..
                },
            ) => IntervalValue::Degree {
                degree: degree.saturating_add(*step),
                semitones: semitones.saturating_add(*shift),
                velocity: *velocity,
            },
            _ => IntervalValue::Rest,
        })
    }

    fn rest() -> Option<Self> {
        Some(IntervalValue::Rest)
    }
}

impl Domain for SemitoneValue {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<SemitoneValue>(payload)
    }

    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        lower_trans(payload, |offset, step| match (offset, step) {
            (SemitoneValue::Semitones(n), SemitoneValue::Semitones(step)) => {
                SemitoneValue::Semitones(n.saturating_add(*step))
            }
            _ => SemitoneValue::Rest,
        })
    }

    fn rest() -> Option<Self> {
        Some(SemitoneValue::Rest)
    }
}

/// Integer semitone offset (or rest) for `.trans(...)` on a non-scale pattern.
#[derive(Clone, Copy, Debug)]
pub(super) enum SemitoneValue {
    Semitones(i32),
    Rest,
}

impl mini::FromMiniAtom for SemitoneValue {
    fn from_atom(atom: &AtomValue) -> Result<Self, ConvertError> {
        let n = match atom {
            AtomValue::Number(n) => *n,
            AtomValue::Altered { .. } => {
                return Err(ConvertError::InvalidAtom(
                    ALTERED_OUTSIDE_SCALE_ERR.to_string(),
                ));
            }
            AtomValue::Hz(_) => {
                return Err(ConvertError::InvalidAtom(
                    ".trans() without .scale(...) expects integer semitone offsets, \
                     so Hz atoms are not allowed"
                        .into(),
                ));
            }
            AtomValue::Note { .. } | AtomValue::Chord { .. } | AtomValue::Scale { .. } => {
                return Err(ConvertError::InvalidAtom(
                    ".trans() without .scale(...) expects integer semitone offsets, \
                     so note names, chords and scales are not allowed"
                        .into(),
                ));
            }
            AtomValue::Truthy => 0.0,
            AtomValue::Word(word) => {
                return Err(mini::convert::ConvertError::KitWord(word.clone()));
            }
            AtomValue::Kit(_) => {
                return Err(ConvertError::InvalidAtom(
                    mini::convert::KIT_HIT_NO_PITCH_ERR.into(),
                ));
            }
        };
        if !n.is_finite() || n.fract() != 0.0 {
            return Err(ConvertError::InvalidAtom(format!(
                ".trans() requires integer semitone offsets, got {n}"
            )));
        }
        if n < f64::from(i32::MIN) || n > f64::from(i32::MAX) {
            return Err(ConvertError::InvalidAtom(format!(
                ".trans() semitone offset {n} is out of range"
            )));
        }
        Ok(SemitoneValue::Semitones(n as i32))
    }

    fn combine_with_head(_head_atoms: &[AtomValue], _tail: &Self) -> Result<Self, ConvertError> {
        Err(ConvertError::ListNotSupported)
    }

    fn rest_value() -> Option<Self> {
        Some(SemitoneValue::Rest)
    }

    fn supports_rest() -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::super::lower::lower_source;
    use super::*;
    use crate::seq::seq_value::SeqPatternParam;

    fn mini(source: &str) -> Value {
        serde_json::to_value(ParsedPatternPayload::parse_for_test(source)).unwrap()
    }

    fn method(kind: &str, pattern: Value, args: Value) -> Value {
        let mut payload = json!({ "__kind": kind, "pattern": pattern });
        let fields = payload.as_object_mut().unwrap();
        fields.extend(args.as_object().unwrap().clone());
        payload
    }

    fn structured(pattern: Value, bools: Value) -> Value {
        method("StructPattern", pattern, json!({ "bool_pattern": bools }))
    }

    fn fast(pattern: Value, factor: Value) -> Value {
        method("FastPattern", pattern, json!({ "factor": factor }))
    }

    fn scaled(pattern: Value) -> Value {
        method("ScalePattern", pattern, json!({ "scale": "c(major)" }))
    }

    fn trans(pattern: Value, rhs: Value) -> Value {
        method("TransPattern", pattern, json!({ "rhs": rhs, "mode": "in" }))
    }

    fn shift(pattern: Value, volts: Value) -> Value {
        shift_by("in", pattern, volts)
    }

    fn shift_by(mode: &str, pattern: Value, volts: Value) -> Value {
        method(
            "ShiftPattern",
            pattern,
            json!({ "volts": volts, "mode": mode }),
        )
    }

    /// Each note of cycle `cycle` as (onset in sixteenths, semitones from C4).
    fn notes_in(cycle: i64, source: Value) -> Vec<(i64, i64)> {
        let source = serde_json::from_value(source).unwrap();
        let (pattern, _) = lower_source(source).unwrap();
        let mut notes: Vec<(i64, i64)> = pattern
            .query_cycle_all(cycle)
            .iter()
            .filter(|hap| hap.has_onset())
            .filter_map(|hap| match hap.value {
                SeqValue::Voltage { volts, .. } => Some((
                    ((hap.whole_begin - cycle as f64) * 16.0).round() as i64,
                    (volts * 12.0).round() as i64,
                )),
                SeqValue::Rest => None,
            })
            .collect();
        notes.sort_unstable();
        notes
    }

    fn notes(source: Value) -> Vec<(i64, i64)> {
        notes_in(0, source)
    }

    fn lower_err(source: Value) -> String {
        let source = serde_json::from_value(source).unwrap();
        lower_source(source).map(|_| ()).unwrap_err()
    }

    #[test]
    fn struct_takes_a_sped_up_rhythm() {
        let source = structured(mini("c4"), fast(mini("x ~"), json!(2)));
        assert_eq!(notes(source), [(0, 0), (8, 0)]);
    }

    #[test]
    fn struct_takes_an_arranged_rhythm() {
        let rhythm = json!({
            "__kind": "ArrangePattern",
            "sections": [
                { "cycles": 1, "pattern": mini("x x") },
                { "cycles": 1, "pattern": mini("~ x") },
            ],
        });
        let source = structured(mini("c4"), rhythm);
        assert_eq!(notes_in(0, source.clone()), [(0, 0), (8, 0)]);
        assert_eq!(notes_in(1, source), [(8, 0)]);
    }

    #[test]
    fn struct_takes_beats_as_steps() {
        let rhythm = method(
            "BeatPattern",
            mini("x"),
            json!({ "t": mini("0,3"), "div": 4 }),
        );
        assert_eq!(notes(structured(mini("c4"), rhythm)), [(0, 0), (12, 0)]);
    }

    #[test]
    fn struct_takes_the_rhythm_of_notes() {
        let melody = mini("d4 ~ e4 f4");
        assert_eq!(
            notes(structured(mini("c4"), melody.clone())),
            [(0, 0), (8, 0), (12, 0)]
        );
        // Each note of a pitched pattern is a step: degree 0 included.
        let pitched = [
            scaled(mini("0 ~ 2 0")),
            fast(scaled(mini("0 ~ 2 0")), json!(1)),
            trans(melody.clone(), mini("0 7")),
            shift(mini("0 ~ -1 0"), json!(1)),
            method("GlidePattern", melody, json!({ "length": 0.1 })),
        ];
        for rhythm in pitched {
            assert_eq!(
                notes(structured(mini("c4"), rhythm.clone())),
                [(0, 0), (8, 0), (12, 0)],
                "{rhythm}"
            );
        }
    }

    #[test]
    fn struct_takes_the_hits_of_a_kit() {
        let mut kit = mini("c4 ~ d4 ~");
        for (step, lane) in [(0, 0), (2, 1)] {
            kit["ast"]["Sequence"][step][0]["Pure"]["node"] = json!({ "Kit": lane });
        }
        let kit = method("KitPattern", kit, json!({ "symbols": ["bd", "sd"] }));
        assert_eq!(notes(structured(mini("c4"), kit)), [(0, 0), (8, 0)]);
    }

    #[test]
    fn steps_that_start_together_play_one_note() {
        for rhythm in [mini("x*2, ~ x, x*4"), scaled(mini("0*2, ~ 4, 2*4"))] {
            let source = structured(mini("c4"), rhythm);
            assert_eq!(notes(source), [(0, 0), (4, 0), (8, 0), (12, 0)]);
        }
        // A speed that changes within the cycle keeps every beat.
        assert_eq!(
            notes(structured(mini("c4"), mini("x*[1 2 4]"))),
            [(0, 0), (8, 0), (12, 0)]
        );
        // The chord itself still plays each of its notes.
        assert_eq!(
            notes(structured(mini("c4,e4"), mini("x, x"))),
            [(0, 0), (0, 4)]
        );
    }

    #[test]
    fn every_step_of_a_shared_onset_lights_up() {
        let spans = |rhythm: Value| {
            let source = serde_json::from_value(structured(mini("c4"), rhythm)).unwrap();
            let mut param = SeqPatternParam::from_source(source).unwrap();
            param.bake(0.0, 1.0);
            let mut spans: Vec<(u32, u32, u32)> = param.cached_haps()[0]
                .span_arena
                .iter()
                .map(|span| (span.pattern_idx, span.start, span.end))
                .collect();
            spans.sort_unstable();
            spans
        };
        assert_eq!(
            spans(mini("x, x, x")),
            [(0, 0, 2), (1, 0, 1), (1, 3, 4), (1, 6, 7)]
        );
    }

    #[test]
    fn a_chord_is_one_step() {
        let chords = trans(mini("c4:M7 ~"), mini("0"));
        assert_eq!(notes(structured(mini("c4"), chords)), [(0, 0)]);
    }

    #[test]
    fn a_rhythm_of_notes_is_checked_as_when_it_plays() {
        let mut unknown_scale = scaled(mini("0"));
        unknown_scale["scale"] = json!("c(nope)");
        let faulty = [
            unknown_scale,
            scaled(mini("c4")),
            trans(mini("c4"), mini("1.5")),
            trans(mini("c4"), scaled(mini("1"))),
            method("GlidePattern", mini("c4"), json!({ "length": mini("c4") })),
        ];
        for rhythm in faulty {
            let played = lower_err(rhythm.clone());
            assert_eq!(lower_err(structured(mini("c4"), rhythm)), played);
        }
    }

    #[test]
    fn a_number_argument_takes_timing_methods() {
        let factor = method("SlowPattern", mini("1 2"), json!({ "factor": 2 }));
        let source = fast(mini("c4 d4"), factor);
        assert_eq!(notes_in(0, source.clone()).len(), 2);
        assert_eq!(notes_in(1, source).len(), 4);
    }

    #[test]
    fn a_silent_step_of_a_number_argument_is_a_gap() {
        let factor = structured(mini("2"), mini("x ~"));
        assert_eq!(notes(fast(mini("c4"), factor)), [(0, 0)]);
    }

    #[test]
    fn trans_takes_an_offset_pattern_with_its_own_trans() {
        let offsets = trans(mini("0 2"), mini("1"));
        let plain = trans(mini("c4 c4"), offsets.clone());
        assert_eq!(notes(plain), [(0, 1), (8, 3)]);
        // Degrees 1 and 3 of C major.
        let degrees = trans(scaled(mini("0 0")), offsets);
        assert_eq!(notes(degrees), [(0, 2), (8, 5)]);
    }

    #[test]
    fn a_step_cut_short_hides_no_other_that_starts_with_it() {
        for rhythm in ["x*[1 0], x", "x, x*[1 0]"] {
            let held = structured(mini("c4"), mini(rhythm));
            let late = method("BeatPattern", held, json!({ "t": 3, "div": 4 }));
            assert_eq!(notes(late), [(12, 0)], "{rhythm}");
        }
    }

    #[test]
    fn an_argument_of_numbers_refuses_notes() {
        for argument in [scaled(mini("1")), trans(mini("1"), mini("1"))] {
            let err = lower_err(fast(mini("c4"), argument));
            assert!(err.contains("takes a pattern of numbers"), "{err}");
        }
        let err = lower_err(trans(mini("c4"), scaled(mini("1"))));
        assert!(err.contains(".scale plays notes"), "{err}");
    }

    #[test]
    fn a_number_argument_reads_only_numbers() {
        for source in ["c e g", "c4:M7", "440hz", "x", "1 c4"] {
            let err = lower_err(fast(mini("c4"), mini(source)));
            assert!(err.contains("take numbers"), "{source}: {err}");
        }
        assert_eq!(notes(fast(mini("c4"), mini("2*2"))), [(0, 0), (8, 0)]);
    }

    /// The text of each source of `source`, with whether it lights up in
    /// cycle 0.
    fn sources(source: Value) -> Vec<(String, bool)> {
        let source = serde_json::from_value(source).unwrap();
        let mut param = SeqPatternParam::from_source(source).unwrap();
        param.bake(0.0, 1.0);
        let spans = &param.cached_haps()[0].span_arena;
        param
            .per_source()
            .iter()
            .enumerate()
            .map(|(i, meta)| {
                let lit = spans.iter().any(|span| span.pattern_idx as usize == i);
                (meta.source.clone(), lit)
            })
            .collect()
    }

    fn lit(texts: &[&str]) -> Vec<(String, bool)> {
        texts.iter().map(|text| (text.to_string(), true)).collect()
    }

    #[test]
    fn shift_adds_volts_to_each_note() {
        let melody = mini("c4 e4");
        assert_eq!(notes(shift(melody.clone(), json!(-1))), [(0, -12), (8, -8)]);
        assert_eq!(
            notes(shift(melody.clone(), mini("0 0.5"))),
            [(0, 0), (8, 10)]
        );
        // The volts are read where the note starts, and a rest silences it.
        assert_eq!(notes(shift(mini("c4"), mini("1 2"))), [(0, 12)]);
        assert_eq!(notes(shift(melody, mini("~ 1"))), [(8, 16)]);
    }

    #[test]
    fn shift_adds_the_volts_as_written() {
        // Finer than a `Fraction` made from a number, which holds 1/10000.
        for volts in [json!(0.00001), mini("0.00001")] {
            let source = serde_json::from_value(shift(mini("0"), volts)).unwrap();
            let (pattern, _) = lower_source(source).unwrap();
            assert_eq!(
                pattern.query_cycle_all(0)[0].value.to_voltage(),
                Some(0.00001)
            );
        }
    }

    #[test]
    fn shift_adds_after_the_scale_on_either_side_of_it() {
        let degrees = mini("0 2");
        let expected = [(0, 6), (8, 10)];
        assert_eq!(notes(shift(scaled(degrees.clone()), json!(0.5))), expected);
        assert_eq!(notes(scaled(shift(degrees.clone(), json!(0.5)))), expected);
        // Degrees still move by scale steps after it.
        let moved = trans(shift(scaled(degrees), json!(0.5)), mini("1"));
        assert_eq!(notes(moved), [(0, 8), (8, 11)]);
    }

    #[test]
    fn shift_lines_up_by_its_mode() {
        let volts = mini("0 1");
        let shifted = |mode| notes(shift_by(mode, mini("c4 e4"), volts.clone()));
        assert_eq!(shifted("squeeze"), [(0, 0), (4, 12), (8, 4), (12, 16)]);
        assert_eq!(
            notes(shift_by("out", mini("c4"), volts.clone())),
            [(0, 0), (8, 12)]
        );
    }

    #[test]
    fn shifts_add_up_and_volts_can_be_shifted() {
        let twice = shift(shift(mini("c4"), json!(1)), mini("0.5"));
        assert_eq!(notes(twice), [(0, 18)]);
        let volts = shift(mini("0 1"), json!(1));
        assert_eq!(notes(shift(mini("c4 c4"), volts)), [(0, 12), (8, 24)]);
    }

    #[test]
    fn shift_takes_only_numbers() {
        for notes in ["c4", "440hz", "x", "c4:M7"] {
            let err = lower_err(shift(mini("c4"), mini(notes)));
            assert!(err.contains("take numbers"), "{notes}: {err}");
        }
        let err = lower_err(shift(mini("c4"), scaled(mini("0"))));
        assert!(err.contains("takes a pattern of numbers"), "{err}");
    }

    #[test]
    fn a_shifts_volts_follow_the_patterns_sources() {
        let source = shift(fast(mini("c4"), mini("1")), fast(mini("0 1"), mini("2")));
        assert_eq!(sources(source), lit(&["c4", "1", "0 1", "2"]));
        assert_eq!(sources(shift(mini("c4"), json!(1))), lit(&["c4"]));
    }

    #[test]
    fn a_glided_rhythm_keeps_its_lengths_source() {
        let glided = method(
            "GlidePattern",
            mini("d4 e4"),
            json!({ "length": mini("0.1 0.2") }),
        );
        let source = trans(structured(mini("c4"), glided), mini("0 7"));
        assert_eq!(sources(source), lit(&["c4", "d4 e4", "0.1 0.2", "0 7"]));
    }

    #[test]
    fn an_arguments_sources_follow_the_patterns() {
        let rhythm = fast(mini("x ~"), mini("2 4"));
        let source = structured(fast(mini("c4"), mini("1")), rhythm);
        assert_eq!(sources(source), lit(&["c4", "1", "x ~", "2 4"]));
    }
}
