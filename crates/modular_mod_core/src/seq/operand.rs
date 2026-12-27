//! The value domains of a pattern method's pattern arguments: `.struct`'s
//! on/off steps, the numbers of `.fast`, `.slow`, `.beat` and `.glide`, and
//! `.trans`'s offsets.
//!
//! An argument is any pattern a patch can build, so each of these is a
//! [`Domain`] and the timing wrappers lower in it as they do for notes.

use std::marker::PhantomData;

use modular_pattern::Fraction;
use modular_pattern::mini::{
    self,
    ast::AtomValue,
    convert::{ALTERED_OUTSIDE_SCALE_ERR, ConvertError},
};
use modular_pattern::sp_combine::combine_sp;

use super::interval_value::IntervalValue;
use super::lower::{
    Domain, Lowered, is_scaled, lower_glide, lower_in, lower_operand, parse_scale, parse_source,
};
use super::seq_value::{
    GlidePatternPayload, KitPatternPayload, ParsedPatternPayload, ScalePatternPayload,
    SeqPatternSource, SeqValue, TransPatternPayload,
};

/// `.struct` steps. A bare pattern's `0` is an off step. A pitched pattern (one
/// with `.scale`, `.trans`, `.glide` or `.kit`) plays notes, whose `0` is a
/// degree or a pitch, so each of its notes is an on step.
impl Domain for bool {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<bool>(payload)
    }

    fn scale(payload: ScalePatternPayload) -> Lowered<Self> {
        note_steps(SeqPatternSource::Scale(payload))
    }

    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        note_steps(SeqPatternSource::Trans(payload))
    }

    fn glide(payload: GlidePatternPayload) -> Lowered<Self> {
        note_steps(SeqPatternSource::Glide(payload))
    }

    fn kit(payload: KitPatternPayload) -> Lowered<Self> {
        note_steps(SeqPatternSource::Kit(payload))
    }

    fn rest() -> Option<Self> {
        Some(false)
    }
}

/// The notes of `source` as on steps, its rests as off steps.
fn note_steps(source: SeqPatternSource) -> Lowered<bool> {
    let (notes, per_source) = NoteStep::<SeqValue>::lower(source)?;
    Ok((notes.fmap(|note| note.on), per_source))
}

/// The atoms and `.trans` offsets of a pitched pattern: a value is only
/// checked, since a step keeps none.
trait Pitched: mini::FromMiniAtom {
    type Offset: Domain;

    fn is_rest(offset: &Self::Offset) -> bool;

    fn lower_steps(source: SeqPatternSource) -> Lowered<NoteStep<Self>> {
        lower_in(source)
    }
}

impl Pitched for SeqValue {
    type Offset = SemitoneValue;

    fn is_rest(offset: &SemitoneValue) -> bool {
        matches!(offset, SemitoneValue::Rest)
    }

    fn lower_steps(source: SeqPatternSource) -> Lowered<NoteStep<Self>> {
        if is_scaled(&source) {
            let (degrees, per_source) = NoteStep::<IntervalValue>::lower(source)?;
            Ok((degrees.fmap(|step| NoteStep::new(step.on)), per_source))
        } else {
            lower_in(source)
        }
    }
}

impl Pitched for IntervalValue {
    type Offset = IntervalValue;

    fn is_rest(offset: &IntervalValue) -> bool {
        matches!(offset, IntervalValue::Rest)
    }
}

/// Whether a pitched pattern whose atoms read as `P` plays a note at a step.
/// A chord is one note.
struct NoteStep<P> {
    on: bool,
    atoms: PhantomData<P>,
}

impl<P> NoteStep<P> {
    fn new(on: bool) -> Self {
        NoteStep {
            on,
            atoms: PhantomData,
        }
    }
}

impl<P> Clone for NoteStep<P> {
    fn clone(&self) -> Self {
        NoteStep::new(self.on)
    }
}

impl<P: Pitched> mini::FromMiniAtom for NoteStep<P> {
    fn from_atom(atom: &AtomValue) -> Result<Self, ConvertError> {
        P::from_atom(atom)?;
        Ok(NoteStep::new(true))
    }

    fn from_notes(atom: &AtomValue) -> Result<Vec<Self>, ConvertError> {
        P::from_notes(atom)?;
        Ok(vec![NoteStep::new(true)])
    }

    fn combine_with_head(_head_atoms: &[AtomValue], _tail: &Self) -> Result<Self, ConvertError> {
        Err(ConvertError::ListNotSupported)
    }

    fn rest_value() -> Option<Self> {
        Some(NoteStep::new(false))
    }

    fn supports_rest() -> bool {
        true
    }

    fn supports_velocity() -> bool {
        true
    }
}

impl<P: Pitched> Domain for NoteStep<P> {
    fn lower(source: SeqPatternSource) -> Lowered<Self> {
        P::lower_steps(source)
    }

    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<Self>(payload)
    }

    fn scale(payload: ScalePatternPayload) -> Lowered<Self> {
        parse_scale(&payload.scale)?;
        Self::lower(*payload.pattern)
    }

    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        let (notes, mut per_source) = Self::lower(*payload.pattern)?;
        let offsets = lower_operand::<P::Offset>(*payload.rhs, &mut per_source)?;
        let steps = combine_sp(&notes, &offsets, payload.mode.to_rt(), |note, offset| {
            NoteStep::new(note.on && !P::is_rest(offset))
        });
        Ok((steps, per_source))
    }

    /// A glide moves no onset, but its length is a source like any other.
    fn glide(payload: GlidePatternPayload) -> Lowered<Self> {
        lower_glide(payload, |note, _, _| note.clone())
    }

    fn kit(payload: KitPatternPayload) -> Lowered<Self> {
        Self::lower(*payload.pattern)
    }

    fn rest() -> Option<Self> {
        Some(NoteStep::new(false))
    }
}

/// An atom of a `.fast`, `.slow`, `.beat` or `.glide` argument: a plain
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

    fn from_list(atoms: &[AtomValue]) -> Result<Self, ConvertError> {
        for atom in atoms {
            Self::from_atom(atom)?;
        }
        f64::from_list(atoms).map(Number)
    }

    fn combine_with_head(head_atoms: &[AtomValue], tail: &Self) -> Result<Self, ConvertError> {
        for atom in head_atoms {
            Self::from_atom(atom)?;
        }
        f64::combine_with_head(head_atoms, &tail.0).map(Number)
    }
}

const NUMBERS_ONLY_ERR: &str = ".fast, .slow, .beat and .glide take numbers, so notes, chords, Hz values and `x` are not \
     allowed in their patterns";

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

/// The degrees added by `.trans` to a scale pattern.
impl Domain for IntervalValue {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<IntervalValue>(payload)
    }

    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        add_offsets(payload, |offset, step| match (offset, step) {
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
        add_offsets(payload, |offset, step| match (offset, step) {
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

/// Lower a `.trans(...)` inside an argument: both sides are in domain `V`,
/// lined up as for notes.
fn add_offsets<V: Domain>(payload: TransPatternPayload, add: fn(&V, &V) -> V) -> Lowered<V> {
    let (lhs, mut per_source) = V::lower(*payload.pattern)?;
    let rhs = lower_operand::<V>(*payload.rhs, &mut per_source)?;
    Ok((
        combine_sp(&lhs, &rhs, payload.mode.to_rt(), add),
        per_source,
    ))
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
