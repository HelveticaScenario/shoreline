//! SeqValue enum and SeqPatternParam for the new pattern-based sequencer.
//!
//! SeqValue represents the different value types that can appear in a sequence:
//! - Voltage values (V/Oct, pre-converted at parse time)
//! - Rests

use std::sync::Arc;

use deserr::{DeserializeError, Deserr, ErrorKind, IntoValue, Map, Sequence, ValuePointerRef};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use modular_dsp_common::scale::ScaleSpec;
use modular_dsp_common::utils::midi_to_voct_f64;
use modular_pattern::{
    Pattern,
    mini::{
        FromMiniAtom, MiniAST,
        ast::AtomValue,
        convert::{ALTERED_OUTSIDE_SCALE_ERR, ConvertError, HasRest, collect_words, kit_words_err},
    },
};
use modular_runtime::{Patch, poly::PORT_MAX_LANES, types::Connect};

use super::cache::{
    CycleStorage, MIN_HAPS_CAP_HINT, SPANS_RESERVE_PER_HAP,
    populate_cycle_storage as cache_populate,
};
use super::glide::GlideBake;
use super::glide_curve::{GlideCurve, GlideEase, GlideMode};

/// Scalar cached hap data. No `Vec` or `Arc` — voices can hold these
/// by value without keeping cycle storage alive.
#[derive(Clone, Debug)]
pub(crate) struct SeqCycleHap {
    pub whole_begin: f64,
    pub whole_end: f64,
    pub part_begin: f64,
    pub part_end: f64,
    pub value: SeqValue,
    pub has_onset: bool,
    /// Range into the owning [`SeqCycleStorage::span_arena`].
    pub span_offset: u32,
    pub span_len: u32,
}

/// Per-cycle storage for Seq. Scalar haps + flat span arena. Each
/// `FlatSpan` carries the `pattern_idx` so a multi-source pattern's
/// highlights know which input string each leaf came from.
pub(crate) type SeqCycleStorage = CycleStorage<SeqCycleHap, super::cache::FlatSpan>;

/// Fill `storage` with the pattern's haps for `cycle`, sorted by `part_begin`
/// (stable, so simultaneous haps keep query order). `Seq::update` relies on the
/// order to binary-search the haps a forward playhead step enters.
pub(crate) fn populate_cycle_storage(
    pattern: &Pattern<SeqValue>,
    cycle: i64,
    bump: &mut bumpalo::Bump,
    storage: &mut SeqCycleStorage,
) {
    cache_populate(pattern, cycle, bump, storage, |hap, haps, span_arena| {
        let span_offset = span_arena.len() as u32;
        hap.context.walk(&mut |pattern_idx, span| {
            span_arena.push(super::cache::FlatSpan {
                pattern_idx,
                start: span.start as u32,
                end: span.end as u32,
            });
        });
        let span_len = span_arena.len() as u32 - span_offset;
        haps.push(SeqCycleHap {
            whole_begin: hap.whole_begin_f64(),
            whole_end: hap.whole_end_f64(),
            part_begin: hap.part_begin_f64(),
            part_end: hap.part_end_f64(),
            value: hap.value,
            has_onset: hap.has_onset(),
            span_offset,
            span_len,
        });
    });
    storage
        .haps
        .sort_by(|a, b| a.part_begin.total_cmp(&b.part_begin));
}

/// Tolerance, in cycles or volts, for matching a held or claimed note to a
/// baked hap across a re-bake.
pub(crate) const HAP_MATCH_EPS: f64 = 1e-6;

/// A value in a sequence pattern.
///
/// Represents the different types of values that can be sequenced:
/// - Voltage (V/Oct, pre-converted from MIDI/note at parse time)
/// - Rests (silence/no output)
#[derive(Clone, Copy, Debug)]
pub enum SeqValue {
    /// V/Oct pitch, converted from notes, MIDI numbers or Hz at parse time.
    Voltage {
        volts: f64,
        /// Length in cycles of the CV ramp into this note, ending on its
        /// onset. Zero jumps.
        glide: f64,
        /// Shape of that ramp.
        ease: GlideEase,
        /// The note's `'` velocity (0–1); unmarked notes have none and play at
        /// full velocity.
        velocity: Option<f32>,
        /// A kit hit's lane, which plays it whatever voice leading would pick.
        lane: Option<u32>,
    },

    /// Rest - no value output, gate goes low
    Rest,
}

impl SeqValue {
    /// A pitch that jumps to its value at onset.
    pub fn voltage(volts: f64) -> Self {
        SeqValue::Voltage {
            volts,
            glide: 0.0,
            ease: GlideEase::default(),
            velocity: None,
            lane: None,
        }
    }

    /// A kit hit's lane; none for a note or rest.
    pub fn lane(&self) -> Option<u32> {
        match self {
            SeqValue::Voltage { lane, .. } => *lane,
            SeqValue::Rest => None,
        }
    }

    /// The note's velocity, 0–1, scaling the groove velocity at its onset.
    pub fn velocity(&self) -> f32 {
        match self {
            SeqValue::Voltage { velocity, .. } => velocity.unwrap_or(1.0),
            SeqValue::Rest => 1.0,
        }
    }

    /// Get the voltage (V/Oct) value.
    /// Returns None for Rest.
    pub fn to_voltage(&self) -> Option<f64> {
        match self {
            SeqValue::Voltage { volts, .. } => Some(*volts),
            SeqValue::Rest => None,
        }
    }

    /// Check if this is a rest value.
    pub fn is_rest(&self) -> bool {
        matches!(self, SeqValue::Rest)
    }

    /// Glide length in cycles; zero for a rest.
    pub fn glide(&self) -> f64 {
        match self {
            SeqValue::Voltage { glide, .. } => *glide,
            SeqValue::Rest => 0.0,
        }
    }

    /// Shape of the ramp into this note; linear for a rest.
    pub fn ease(&self) -> GlideEase {
        match self {
            SeqValue::Voltage { ease, .. } => *ease,
            SeqValue::Rest => GlideEase::default(),
        }
    }

    /// True when both are rests, or both are the same pitch within
    /// [`HAP_MATCH_EPS`] on the same kit lane. Glide length does not count.
    pub(crate) fn same_pitch(&self, other: &SeqValue) -> bool {
        match (self, other) {
            (
                SeqValue::Voltage {
                    volts: a, lane: la, ..
                },
                SeqValue::Voltage {
                    volts: b, lane: lb, ..
                },
            ) => la == lb && (a - b).abs() < HAP_MATCH_EPS,
            (SeqValue::Rest, SeqValue::Rest) => true,
            _ => false,
        }
    }
}

/// Convert a note letter, accidental, and octave to MIDI note number.
fn note_to_midi(letter: char, accidental: Option<char>, octave: Option<i32>) -> Option<i32> {
    let base = match letter.to_ascii_lowercase() {
        'c' => 0,
        'd' => 2,
        'e' => 4,
        'f' => 5,
        'g' => 7,
        'a' => 9,
        'b' => 11,
        _ => return None,
    };

    let acc_offset = match accidental {
        Some('#') => 1,
        Some('b') => -1,
        _ => 0,
    };

    // Default octave to 4 if not specified
    let oct = octave.unwrap_or(4);
    Some((oct + 1) * 12 + base + acc_offset)
}

impl FromMiniAtom for SeqValue {
    fn from_atom(atom: &AtomValue) -> Result<Self, ConvertError> {
        match atom {
            AtomValue::Number(n) => {
                // Bare numbers are voltages directly (1V/oct CV).
                Ok(SeqValue::voltage(*n))
            }
            AtomValue::Hz(hz) => {
                // Convert Hz to MIDI then to voltage.
                let midi = 12.0 * (hz / 440.0).log2() + 69.0;
                Ok(SeqValue::voltage(midi_to_voct_f64(midi)))
            }
            AtomValue::Note {
                letter,
                accidental,
                octave,
            } => {
                if let Some(midi) = note_to_midi(*letter, *accidental, *octave) {
                    Ok(SeqValue::voltage(midi_to_voct_f64(f64::from(midi))))
                } else {
                    Err(ConvertError::InvalidAtom(format!(
                        "Invalid note: {}{}{}",
                        letter,
                        accidental
                            .as_ref()
                            .map(|s| s.to_string())
                            .unwrap_or_default(),
                        octave.map(|o| o.to_string()).unwrap_or_default()
                    )))
                }
            }
            AtomValue::Chord { .. } | AtomValue::Scale { .. } => Err(ConvertError::InvalidAtom(
                "a chord or scale plays several notes, so it cannot stand for a single value"
                    .to_string(),
            )),
            AtomValue::Truthy => Ok(SeqValue::voltage(0.0)),
            AtomValue::Altered { .. } => Err(ConvertError::InvalidAtom(
                ALTERED_OUTSIDE_SCALE_ERR.to_string(),
            )),
            AtomValue::Kit(lane) => Ok(SeqValue::Voltage {
                volts: 0.0,
                glide: 0.0,
                ease: GlideEase::default(),
                velocity: None,
                lane: Some(*lane),
            }),
            AtomValue::Word(word) => Err(ConvertError::KitWord(word.clone())),
        }
    }

    fn from_notes(atom: &AtomValue) -> Result<Vec<Self>, ConvertError> {
        let root = |letter: &char, accidental: &Option<char>, octave: &Option<i32>| {
            note_to_midi(*letter, *accidental, *octave)
                .ok_or_else(|| ConvertError::InvalidAtom(format!("invalid root note {letter}")))
        };
        let spec = match atom {
            AtomValue::Chord {
                letter,
                accidental,
                octave,
                chord,
            } => ScaleSpec::note_chord(root(letter, accidental, octave)?, chord),
            AtomValue::Scale {
                letter,
                accidental,
                octave,
                scale,
            } => ScaleSpec::note_scale(root(letter, accidental, octave)?, scale),
            _ => return Ok(vec![Self::from_atom(atom)?]),
        };
        Ok(spec
            .map_err(ConvertError::InvalidAtom)?
            .note_voltages()
            .map(SeqValue::voltage)
            .collect())
    }

    fn from_list(atoms: &[AtomValue]) -> Result<Self, ConvertError> {
        // Lists are handled by the scale operator, not here
        if atoms.len() == 1 {
            Self::from_atom(&atoms[0])
        } else {
            Err(ConvertError::ListNotSupported)
        }
    }

    fn combine_with_head(_head_atoms: &[AtomValue], _tail: &Self) -> Result<Self, ConvertError> {
        // SeqValue doesn't support head:tail combination directly.
        // Use operators like scale() for combining notes with scale patterns.
        Err(ConvertError::ListNotSupported)
    }

    fn rest_value() -> Option<Self> {
        Some(SeqValue::Rest)
    }

    fn supports_rest() -> bool {
        true
    }

    fn supports_velocity() -> bool {
        true
    }

    fn with_velocity(&self, velocity: f32) -> Self {
        let mut value = *self;
        if let SeqValue::Voltage {
            velocity: v @ None, ..
        } = &mut value
        {
            *v = Some(velocity);
        }
        value
    }
}

impl HasRest for SeqValue {
    fn rest_value() -> Self {
        SeqValue::Rest
    }
}

/// JSON payload shape delivered in the patch graph for
/// `SeqPatternParam`. Produced client-side by
/// the TypeScript `$(...)` helper in `src/main/dsl/miniNotation/`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, JsonSchema)]
pub struct ParsedPatternPayload {
    /// The parsed AST.
    pub ast: MiniAST,
    /// The original mini-notation source string.
    pub source: String,
    /// Pre-computed leaf spans (used for Monaco tracked decorations).
    pub all_spans: Vec<(usize, usize)>,
}

impl ParsedPatternPayload {
    /// Build a payload by parsing a mini-notation string via the in-crate
    /// test parser. Integration tests in `tests/` need this (they're a
    /// separate crate, so `#[cfg(test)]` items in the lib aren't visible).
    /// The production path is the TypeScript `$()` helper; this exists
    /// only so existing Rust fixtures don't need to hand-build ASTs.
    #[doc(hidden)]
    pub fn parse_for_test(source: &str) -> Self {
        // An empty or whitespace-only source has no atoms to parse. Build a
        // payload that preserves the original string so the `from_*`
        // ingestion paths can reject it via their `trim().is_empty()` guard
        // (the production parser rejects such input outright).
        if source.trim().is_empty() {
            return Self {
                ast: MiniAST::Sequence(Vec::new()),
                source: source.to_string(),
                all_spans: Vec::new(),
            };
        }
        let ast = modular_pattern::mini::parse_ast(source)
            .expect("test_parser should parse the fixture source");
        let all_spans = modular_pattern::mini::collect_leaf_spans(&ast);
        ParsedPatternPayload {
            ast,
            source: source.to_string(),
            all_spans,
        }
    }
}

#[cfg(test)]
impl From<&str> for ParsedPatternPayload {
    fn from(source: &str) -> Self {
        Self::parse_for_test(source)
    }
}

#[cfg(test)]
impl From<String> for ParsedPatternPayload {
    fn from(source: String) -> Self {
        Self::parse_for_test(&source)
    }
}

/// Deserr bridge — round-trip via `serde_json::Value`. The payload is
/// structurally complex (recursive `MiniAST`), so a hand-rolled deserr
/// impl would duplicate the existing serde `Deserialize` impl. deserr's
/// `IntoValue` is trivially convertible to `serde_json::Value`, so we
/// lean on that.
impl<E: DeserializeError> Deserr<E> for ParsedPatternPayload {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> Result<Self, E> {
        let json = value_to_json(value);
        serde_json::from_value::<ParsedPatternPayload>(json).map_err(|e| {
            deserr::take_cf_content(E::error::<V>(
                None,
                ErrorKind::Unexpected {
                    msg: format!("invalid parsed pattern payload: {e}"),
                },
                location,
            ))
        })
    }
}

fn value_to_json<V: IntoValue>(value: deserr::Value<V>) -> serde_json::Value {
    match value {
        deserr::Value::Null => serde_json::Value::Null,
        deserr::Value::Boolean(b) => serde_json::Value::Bool(b),
        deserr::Value::Integer(i) => serde_json::Value::Number(i.into()),
        deserr::Value::NegativeInteger(i) => serde_json::Value::Number(i.into()),
        deserr::Value::Float(f) => serde_json::Number::from_f64(f)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null),
        deserr::Value::String(s) => serde_json::Value::String(s),
        deserr::Value::Sequence(seq) => serde_json::Value::Array(
            seq.into_iter()
                .map(|v: V| value_to_json::<V>(v.into_value()))
                .collect(),
        ),
        deserr::Value::Map(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map.into_iter() {
                out.insert(k, value_to_json::<V>(v.into_value()));
            }
            serde_json::Value::Object(out)
        }
    }
}

/// Strudel-style alignment mode of a `.trans` link. Wire form uses
/// lowercase strings (`"in"`, `"out"`, `"mix"`, `"squeeze"`,
/// `"squeezeout"`, `"reset"`, `"restart"`) to match the TS builder.
/// Mirrors [`modular_pattern::sp_combine::SpAlignmentMode`].
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum SpAlignmentMode {
    In,
    Out,
    Mix,
    Squeeze,
    SqueezeOut,
    Reset,
    Restart,
}

impl SpAlignmentMode {
    pub(crate) fn to_rt(self) -> modular_pattern::sp_combine::SpAlignmentMode {
        use modular_pattern::sp_combine::SpAlignmentMode as Rt;
        match self {
            Self::In => Rt::In,
            Self::Out => Rt::Out,
            Self::Mix => Rt::Mix,
            Self::Squeeze => Rt::Squeeze,
            Self::SqueezeOut => Rt::SqueezeOut,
            Self::Reset => Rt::Reset,
            Self::Restart => Rt::Restart,
        }
    }
}

/// JSON payload for `pattern.scale(scale)`: read `pattern`'s atoms as
/// 0-indexed degrees of `scale`. Every note under it resolves through this
/// scale, replacing one an inner `.scale(...)` gave it.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct ScalePatternPayload {
    /// Discriminator — TS-side `.scale` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Scale` variant.
    #[serde(rename = "__kind")]
    pub kind: ScaleKindTag,
    pub pattern: Box<SeqPatternSource>,
    pub scale: String,
}

/// Phantom discriminator matching the literal `"ScalePattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum ScaleKindTag {
    ScalePattern,
}

/// JSON payload for `pattern.trans(rhs)`: add `rhs` to `pattern`, aligned by
/// `mode` — as scale degrees on a scale pattern, or as V/Oct semitone offsets
/// otherwise. `rhs` is its own highlightable source, after `pattern`'s.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct TransPatternPayload {
    /// Discriminator — TS-side `.trans` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Trans` variant.
    #[serde(rename = "__kind")]
    pub kind: TransKindTag,
    pub pattern: Box<SeqPatternSource>,
    pub rhs: ParsedPatternPayload,
    pub mode: SpAlignmentMode,
}

/// Phantom discriminator matching the literal `"TransPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum TransKindTag {
    TransPattern,
}

/// Cycle count for an `$arrange(...)` section: a finite positive integer, or
/// the sentinel string `"Infinity"` for an infinite tail section. JSON can't
/// carry a numeric infinity, so the TS `$arrange` helper emits the string
/// `"Infinity"`; any finite count arrives as a JSON number.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum SectionCycles {
    Finite(f64),
    Infinite(InfinityTag),
}

/// Phantom discriminator matching the literal `"Infinity"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
pub enum InfinityTag {
    #[serde(rename = "Infinity")]
    Infinity,
}

/// Largest finite section length, mirroring `MAX_RIBBON_OFFSET` — keeps cycle
/// sums well within `i64`/`f64`-exact range.
const MAX_SECTION_CYCLES: f64 = 1_000_000.0;

impl SectionCycles {
    /// Resolve to a validated positive-integer `Fraction`, or `None` for the
    /// infinite sentinel. Rejects non-finite, non-integer, ≤ 0, and over-cap.
    pub(crate) fn to_finite_cycles(self) -> Result<Option<modular_pattern::Fraction>, String> {
        match self {
            SectionCycles::Infinite(_) => Ok(None),
            SectionCycles::Finite(n) => {
                // Non-finite values need no explicit guard: NaN and +∞ fail the
                // `fract` check below and -∞ fails the `<= 0` check, so each is
                // rejected before the `n as i64` cast.
                if n <= 0.0 {
                    return Err(format!(
                        "$arrange cycle count must be a positive integer, got {n}"
                    ));
                }
                if n.fract() != 0.0 {
                    return Err(format!(
                        "$arrange cycle count must be a whole number of cycles, got {n}"
                    ));
                }
                if n > MAX_SECTION_CYCLES {
                    return Err(format!(
                        "$arrange cycle count must be {MAX_SECTION_CYCLES} cycles or fewer"
                    ));
                }
                Ok(Some(modular_pattern::Fraction::from_integer(n as i64)))
            }
        }
    }
}

/// Phantom discriminator matching the literal `"ArrangePattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum ArrangeKindTag {
    ArrangePattern,
}

/// One section of an `$arrange(...)` payload: a cycle budget plus a pattern.
/// `pattern` is any [`SeqPatternSource`] (recursively), so a section may be a
/// `$`, a scale pattern, or a nested `$arrange`.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct ArrangeSectionPayload {
    pub cycles: SectionCycles,
    pub pattern: SeqPatternSource,
}

/// JSON payload for `$cycle($arrange(...))`. Sections play in order, each for
/// its cycle budget; the whole loops with period `Σ cycles`. A trailing section
/// with `cycles == "Infinity"` loops forever once reached.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct ArrangePatternPayload {
    /// Discriminator — TS-side `$arrange` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Arrange` variant.
    #[serde(rename = "__kind")]
    pub kind: ArrangeKindTag,
    pub sections: Vec<ArrangeSectionPayload>,
}

/// Phantom discriminator matching the literal `"FastPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum FastKindTag {
    FastPattern,
}

/// Phantom discriminator matching the literal `"SlowPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum SlowKindTag {
    SlowPattern,
}

/// Phantom discriminator matching the literal `"StructPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum StructKindTag {
    StructPattern,
}

/// Phantom discriminator matching the literal `"BeatPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum BeatKindTag {
    BeatPattern,
}

/// Phantom discriminator matching the literal `"StepPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum StepKindTag {
    StepPattern,
}

/// JSON payload for a `$grid`'s steps: mini-notation written as `<steps>*N`,
/// played as written. An empty `source` plays nothing.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct StepPatternPayload {
    #[serde(rename = "__kind")]
    pub kind: StepKindTag,
    pub ast: MiniAST,
    pub source: String,
    pub all_spans: Vec<(usize, usize)>,
    /// Cycles `ast` plays late, as `(numerator, denominator)`: steps whose
    /// last note is tied into their start play from that note, this late.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub late: Option<(i64, i64)>,
}

/// Phantom discriminator matching the literal `"KitPattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum KitKindTag {
    KitPattern,
}

/// JSON payload for `$(...).kit(symbols)`: `pattern` with every word already
/// resolved to the `Kit` atom of its symbol's lane, so each hit plays that
/// lane.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct KitPatternPayload {
    /// Discriminator — TS-side `.kit` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Kit` variant.
    #[serde(rename = "__kind")]
    pub kind: KitKindTag,
    pub pattern: Box<SeqPatternSource>,
    /// The kit's symbols, one lane each, in lane order.
    pub symbols: Vec<String>,
}

/// Phantom discriminator matching the literal `"GlidePattern"` string.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "PascalCase")]
pub enum GlideKindTag {
    GlidePattern,
}

/// A `.fast`/`.slow` factor. A bare number (`.fast(2)`) is a constant speed —
/// not a highlightable source. A parsed pattern (`.fast("2 4")`) becomes its own
/// highlightable source, so its active value lights up in the editor as it
/// drives the speed. A non-positive factor (`0` or negative) yields silence,
/// matching how the in-string `*`/`/` operators lower the same factors.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum FactorPayload {
    /// `.fast(2)` — a constant. JSON numbers match this before `Pattern`.
    Const(f64),
    /// `.fast("2 4")` — a parsed number pattern.
    Pattern(ParsedPatternPayload),
}

/// JSON payload for `$(...).fast(factor)`: speed `pattern` up by `factor`.
/// `pattern` is any [`SeqPatternSource`] (recursively), so `.fast` chains and
/// nests over `$`, scale patterns, `$arrange`, and other wrappers.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct FastPatternPayload {
    /// Discriminator — TS-side `.fast` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Fast` variant.
    #[serde(rename = "__kind")]
    pub kind: FastKindTag,
    pub pattern: Box<SeqPatternSource>,
    pub factor: FactorPayload,
}

/// JSON payload for `$(...).slow(factor)`: the time-inverse of
/// [`FastPatternPayload`]. See it for `pattern`/`factor` semantics.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct SlowPatternPayload {
    /// Discriminator — TS-side `.slow` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Slow` variant.
    #[serde(rename = "__kind")]
    pub kind: SlowKindTag,
    pub pattern: Box<SeqPatternSource>,
    pub factor: FactorPayload,
}

/// JSON payload for `$(...).struct(boolPattern)`: take event timing from a
/// boolean mini-notation pattern (`"x ~ x x"`, `"1 0 1"`), sampling values
/// from `pattern`. Falsy and rest slots become rests.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct StructPatternPayload {
    /// Discriminator — TS-side `.struct` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Struct` variant.
    #[serde(rename = "__kind")]
    pub kind: StructKindTag,
    pub pattern: Box<SeqPatternSource>,
    /// The boolean structure pattern — always a parsed mini-notation string,
    /// its own highlightable source.
    pub bool_pattern: ParsedPatternPayload,
}

/// JSON payload for `$(...).beat(t, div)`: place the sampled source value
/// in the beat slot `[t/div, (t+1)/div)` of every cycle, silence elsewhere.
/// `t` is typically a comma stack (`"0,7,10"` — one onset per index); both
/// `t` and `div` follow [`FactorPayload`]'s const-vs-pattern duality.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct BeatPatternPayload {
    /// Discriminator — TS-side `.beat` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Beat` variant.
    #[serde(rename = "__kind")]
    pub kind: BeatKindTag,
    pub pattern: Box<SeqPatternSource>,
    pub t: FactorPayload,
    pub div: FactorPayload,
}

/// JSON payload for `$(...).glide(length, curve, mode)`: give each note of
/// `pattern` a CV ramp `length` cycles long that ends on its onset, shaped by
/// `curve` eased at `mode`'s end. `length` follows [`FactorPayload`]'s
/// const-vs-pattern duality and is sampled at each onset; negative lengths
/// jump.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct GlidePatternPayload {
    /// Discriminator — TS-side `.glide` sets this so the `SeqPatternSource`
    /// untagged enum picks the `Glide` variant.
    #[serde(rename = "__kind")]
    pub kind: GlideKindTag,
    pub pattern: Box<SeqPatternSource>,
    pub length: FactorPayload,
    #[serde(default)]
    pub curve: GlideCurve,
    #[serde(default)]
    pub mode: GlideMode,
}

/// Wire-level dispatch shape: a `.scale`/`.trans`/`.fast`/`.slow`/`.struct`/
/// `.beat`/`.glide` wrapper, an `$arrange` payload, or a single
/// `ParsedPatternPayload` (a bare `$(...)`).
///
/// The `__kind`-tagged variants are listed before the untagged `Single`; each
/// carries a distinct required `__kind` literal, so the untagged enum
/// disambiguates them unambiguously before falling back to `Single`.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum SeqPatternSource {
    Fast(FastPatternPayload),
    Slow(SlowPatternPayload),
    Struct(StructPatternPayload),
    Beat(BeatPatternPayload),
    Glide(GlidePatternPayload),
    Kit(KitPatternPayload),
    Arrange(ArrangePatternPayload),
    Scale(ScalePatternPayload),
    Trans(TransPatternPayload),
    Steps(StepPatternPayload),
    Single(ParsedPatternPayload),
}

impl Default for SeqPatternSource {
    fn default() -> Self {
        Self::Single(ParsedPatternPayload::default())
    }
}

impl SeqPatternSource {
    /// The symbols of the kit this pattern plays; none unless it is a kit.
    /// An arrangement is a kit when its first section is: `$arrange` gives
    /// every section of a kit arrangement the same symbols.
    pub fn kit_symbols(&self) -> Option<&[String]> {
        match self {
            SeqPatternSource::Kit(p) => Some(&p.symbols),
            SeqPatternSource::Fast(p) => p.pattern.kit_symbols(),
            SeqPatternSource::Slow(p) => p.pattern.kit_symbols(),
            SeqPatternSource::Struct(p) => p.pattern.kit_symbols(),
            SeqPatternSource::Beat(p) => p.pattern.kit_symbols(),
            SeqPatternSource::Glide(p) => p.pattern.kit_symbols(),
            SeqPatternSource::Arrange(p) => p.sections.first()?.pattern.kit_symbols(),
            SeqPatternSource::Scale(_)
            | SeqPatternSource::Trans(_)
            | SeqPatternSource::Steps(_)
            | SeqPatternSource::Single(_) => None,
        }
    }

    /// Every distinct word the pattern plays as a value, in source order;
    /// none from a kit, which plays its words. Operand patterns (`.struct`,
    /// `.fast` factors) are skipped, since no kit plays them, and so are
    /// `.scale` and `.trans`, which a kit refuses.
    fn collect_value_words(&self, words: &mut Vec<String>) {
        match self {
            SeqPatternSource::Single(p) => collect_words(&p.ast, words),
            SeqPatternSource::Steps(p) => collect_words(&p.ast, words),
            SeqPatternSource::Fast(p) => p.pattern.collect_value_words(words),
            SeqPatternSource::Slow(p) => p.pattern.collect_value_words(words),
            SeqPatternSource::Struct(p) => p.pattern.collect_value_words(words),
            SeqPatternSource::Beat(p) => p.pattern.collect_value_words(words),
            SeqPatternSource::Glide(p) => p.pattern.collect_value_words(words),
            SeqPatternSource::Arrange(p) => p
                .sections
                .iter()
                .for_each(|section| section.pattern.collect_value_words(words)),
            SeqPatternSource::Kit(_) | SeqPatternSource::Scale(_) | SeqPatternSource::Trans(_) => {}
        }
    }
}

/// Per-source metadata retained for span tracking — one entry per
/// mini-notation string in a pattern, used to highlight each one.
#[derive(Clone, Debug, Default)]
pub struct SeqSourceMeta {
    pub source: String,
    pub all_spans: Vec<(usize, usize)>,
}

/// A pattern parameter that wraps a parsed pattern payload and its
/// derived runtime state.
///
/// Wire shape is [`SeqPatternSource`]. The resolved runtime is a
/// [`Pattern<SeqValue>`] plus per-cycle hap storage.
#[derive(Clone, Default, Debug)]
pub struct SeqPatternParam {
    /// Per-source metadata (always at least one entry once parsed).
    /// Every mini-notation string in the pattern pushes one entry.
    pub(crate) per_source: Vec<SeqSourceMeta>,

    /// True for every shape but a bare `$(...)`, so `get_state` emits
    /// `pattern.0`, `pattern.1`, ... rather than the single `pattern` key.
    pub(crate) is_multi_source: bool,

    /// The symbols of the kit the pattern plays, one lane each.
    kit_symbols: Option<Arc<[String]>>,

    /// Whether the pattern is a `$grid`'s note-mode steps, as written or as
    /// degrees of its scale, either sampled by its struct, which may sound no
    /// more notes at once than its lanes.
    note_steps: bool,

    /// The parsed pattern.
    pub(crate) pattern: Option<Pattern<SeqValue>>,

    /// Baked haps for the ribbon window `[offset, offset+length)`, one
    /// `SeqCycleStorage` per cycle. Filled by [`SeqPatternParam::bake`].
    /// Shared, so cloning params (every params-cache hit) never copies the
    /// bake. The audio thread never drops the last reference: replaced modules
    /// return through the garbage queue and drop on the main thread.
    pub(crate) cached_haps: Arc<[SeqCycleStorage]>,

    /// Where the baked notes' glide windows open. Shared and dropped like
    /// `cached_haps`.
    pub(crate) glide: Arc<GlideBake>,
}

impl JsonSchema for SeqPatternParam {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        SeqPatternSource::schema_name()
    }
    fn schema_id() -> std::borrow::Cow<'static, str> {
        // schemars keys definitions by `schema_id`, not `schema_name`. Delegate
        // the id too so this param and the real `SeqPatternSource` enum share one
        // definition. Without this, the param's default id (the bare
        // `"SeqPatternSource"`) differs from the derived enum's module-path-
        // qualified id, so the recursive `pattern` fields that reference the enum
        // (arrange sections, `.fast`/`.slow` wrappers) spawn a byte-identical
        // duplicate definition named `SeqPatternSource2`.
        SeqPatternSource::schema_id()
    }
    fn json_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
        // Delegate the inline content directly (not `subschema_for`): with a
        // shared `schema_id`, a `subschema_for::<SeqPatternSource>()` here would
        // return a `$ref` to the definition currently being built, making the
        // definition body a self-reference.
        SeqPatternSource::json_schema(generator)
    }
}

/// Whether `source` is a `$grid`'s note-mode steps: as written or as degrees
/// of its scale, and either sampled by its struct.
fn is_note_steps(source: &SeqPatternSource) -> bool {
    match source {
        SeqPatternSource::Steps(_) => true,
        SeqPatternSource::Scale(p) => matches!(*p.pattern, SeqPatternSource::Steps(_)),
        SeqPatternSource::Struct(p) => {
            !matches!(*p.pattern, SeqPatternSource::Struct(_)) && is_note_steps(&p.pattern)
        }
        _ => false,
    }
}

impl SeqPatternParam {
    /// A parsed pattern with nothing baked yet. `Seq`'s `validate` hook bakes
    /// the ribbon window once both `pattern` and `ribbon` are known.
    fn unbaked(
        pattern: Pattern<SeqValue>,
        per_source: Vec<SeqSourceMeta>,
        is_multi_source: bool,
    ) -> Self {
        Self {
            per_source,
            is_multi_source,
            kit_symbols: None,
            note_steps: false,
            pattern: Some(pattern),
            cached_haps: Arc::default(),
            glide: Arc::default(),
        }
    }

    /// Lower and validate a wire pattern. Only a bare `$(...)` keeps the
    /// single `pattern` highlight key; every other shape keys its sources
    /// `pattern.0`, `pattern.1`, …, as the TS factory registers their spans.
    pub fn from_source(source: SeqPatternSource) -> Result<Self, String> {
        let is_multi_source = !matches!(
            source,
            SeqPatternSource::Single(_) | SeqPatternSource::Steps(_)
        );
        let mut words = Vec::new();
        source.collect_value_words(&mut words);
        if !words.is_empty() {
            return Err(kit_words_err(&words));
        }
        let kit_symbols = source.kit_symbols().map(Arc::from);
        let note_steps = is_note_steps(&source);
        let (pattern, per_source) = super::lower::lower_source(source)?;
        Ok(Self {
            kit_symbols,
            note_steps,
            ..Self::unbaked(pattern, per_source, is_multi_source)
        })
    }

    /// The lane count of the kit the pattern plays; none unless it is one.
    pub fn kit_lanes(&self) -> Option<usize> {
        self.kit_symbols.as_ref().map(|symbols| symbols.len())
    }

    /// The error for the first kit hit the baked ribbon starts more than once
    /// at one instant, such as `bd, bd`, quoting its pattern with each of
    /// those atoms marked. A later hit may start while an earlier one still
    /// sounds: it takes over the lane.
    pub(crate) fn stacked_kit_hit_err(&self) -> Option<String> {
        let symbols = self.kit_symbols.as_deref()?;
        for cycle in self.cached_haps.iter() {
            let mut onsets: Vec<(u32, f64, usize)> = cycle
                .haps
                .iter()
                .enumerate()
                .filter(|(_, hap)| hap.has_onset)
                .filter_map(|(index, hap)| Some((hap.value.lane()?, hap.whole_begin, index)))
                .collect();
            onsets.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
            let Some(run) = onsets
                .chunk_by(|a, b| a.0 == b.0 && a.1 == b.1)
                .find(|run| run.len() > 1)
            else {
                continue;
            };
            let symbol = &symbols[run[0].0 as usize];
            let stacked: Vec<usize> = run.iter().map(|&(.., index)| index).collect();
            let times = if run.len() == 2 {
                "twice".to_string()
            } else {
                format!("{} times", run.len())
            };
            let marked = self.mark_atoms(cycle, &stacked, symbol);
            let place = if marked.is_empty() {
                String::new()
            } else {
                format!(" in {marked}")
            };
            return Some(format!(
                "`{symbol}` starts {times} at the same moment{place}; keep only one"
            ));
        }
        None
    }

    /// The most haps sounding at once anywhere in the baked ribbon: the
    /// cycle they sound in and their indices, or `None` when nothing sounds.
    /// A baked hap's part never leaves its cycle, so each cycle is swept on
    /// its own, in `part_begin` order. Rests and zero-length parts never
    /// sound, and a part ending exactly where another starts does not
    /// overlap it.
    pub(crate) fn widest_sounding(&self) -> Option<(usize, Vec<usize>)> {
        let mut widest: Option<(usize, Vec<usize>)> = None;
        let mut sounding: Vec<(f64, usize)> = Vec::new();
        for (cycle, storage) in self.cached_haps.iter().enumerate() {
            sounding.clear();
            let mut haps = storage
                .haps
                .iter()
                .enumerate()
                .filter(|(_, hap)| !hap.value.is_rest() && hap.part_end > hap.part_begin)
                .peekable();
            while let Some((index, hap)) = haps.next() {
                sounding.retain(|&(end, _)| end > hap.part_begin);
                sounding.push((hap.part_end, index));
                let more_start_here = haps
                    .peek()
                    .is_some_and(|(_, next)| next.part_begin == hap.part_begin);
                if !more_start_here
                    && widest
                        .as_ref()
                        .is_none_or(|(_, indices)| sounding.len() > indices.len())
                {
                    widest = Some((cycle, sounding.iter().map(|&(_, index)| index).collect()));
                }
            }
        }
        widest
    }

    /// The error for `$grid` note-mode steps that sound more notes at once
    /// than `lanes` anywhere in the baked ribbon, quoting the steps with the
    /// most notes sounding together marked.
    pub(crate) fn steps_overflow_err(&self, lanes: usize) -> Option<String> {
        if !self.note_steps {
            return None;
        }
        let (cycle, indices) = self.widest_sounding()?;
        let count = indices.len();
        if count <= lanes {
            return None;
        }
        let marked = self.quote_marked(&self.hap_spans(&self.cached_haps[cycle], &indices));
        let lane_word = if lanes == 1 { "lane" } else { "lanes" };
        let fix = if count <= PORT_MAX_LANES {
            format!("set `{{ lanes: {count} }}`")
        } else {
            format!("a `$grid` plays at most {PORT_MAX_LANES}, so play fewer notes together")
        };
        Some(format!(
            "{count} notes sound at once in {marked}, but this `$grid` has {lanes} {lane_word}: {fix}"
        ))
    }

    /// The spans of the haps at `indices` that slice their source, as
    /// `(source, start, end)`, sorted and distinct.
    fn hap_spans(&self, cycle: &SeqCycleStorage, indices: &[usize]) -> Vec<(usize, usize, usize)> {
        let mut spans: Vec<(usize, usize, usize)> = indices
            .iter()
            .flat_map(|&index| {
                let hap = &cycle.haps[index];
                let start = hap.span_offset as usize;
                &cycle.span_arena[start..start + hap.span_len as usize]
            })
            .map(|span| {
                (
                    span.pattern_idx as usize,
                    span.start as usize,
                    span.end as usize,
                )
            })
            .filter(|&(source, start, end)| {
                start < end
                    && self
                        .per_source
                        .get(source)
                        .is_some_and(|meta| meta.source.get(start..end).is_some())
            })
            .collect();
        spans.sort_unstable();
        spans.dedup();
        spans
    }

    /// Each source the haps at `indices` play from, quoted with their
    /// `symbol` atoms marked `»symbol«`. When fewer atoms than haps are
    /// marked, an operand such as `.struct("x, x")` stacks them, so its
    /// atoms are marked too.
    fn mark_atoms(&self, cycle: &SeqCycleStorage, indices: &[usize], symbol: &str) -> String {
        let mut spans = self.hap_spans(cycle, indices);
        let is_symbol = |&(source, start, end): &(usize, usize, usize)| {
            &self.per_source[source].source[start..end] == symbol
        };
        let symbol_marks = spans.iter().filter(|span| is_symbol(span)).count();
        if symbol_marks >= indices.len() {
            spans.retain(is_symbol);
        } else {
            let symbol_sources: Vec<usize> = spans
                .iter()
                .filter(|span| is_symbol(span))
                .map(|span| span.0)
                .collect();
            spans.retain(|span| is_symbol(span) || !symbol_sources.contains(&span.0));
        }
        self.quote_marked(&spans)
    }

    /// Each source `spans` (sorted, from [`Self::hap_spans`]) fall in,
    /// quoted with those spans marked `»…«`; empty when there are none.
    fn quote_marked(&self, spans: &[(usize, usize, usize)]) -> String {
        let mut out = String::new();
        for group in spans.chunk_by(|a, b| a.0 == b.0) {
            if !out.is_empty() {
                out.push_str(" and ");
            }
            let text = &self.per_source[group[0].0].source;
            out.push('`');
            let mut at = 0;
            for &(_, start, end) in group {
                if start < at {
                    continue;
                }
                out.push_str(&text[at..start]);
                out.push('»');
                out.push_str(&text[start..end]);
                out.push('«');
                at = end;
            }
            out.push_str(&text[at..]);
            out.push('`');
        }
        out
    }

    /// Get the parsed pattern.
    pub fn pattern(&self) -> Option<&Pattern<SeqValue>> {
        self.pattern.as_ref()
    }

    /// Per-source metadata. Single-source payloads return a
    /// one-element slice; other shapes return one entry per source string.
    pub(crate) fn per_source(&self) -> &[SeqSourceMeta] {
        &self.per_source
    }

    /// `true` for every shape but a bare `$(...)` (param span output keyed
    /// by `pattern.0`, `pattern.1`, ...).
    pub(crate) fn is_multi_source(&self) -> bool {
        self.is_multi_source
    }

    /// Get the baked cycle storages for the ribbon window.
    pub(crate) fn cached_haps(&self) -> &[SeqCycleStorage] {
        &self.cached_haps
    }

    /// Bake every integer cycle the ribbon window `[offset, offset+length)`
    /// touches into `cached_haps`, replacing any previous bake. Runs on the
    /// main thread at parse time (from `Seq`'s `validate` hook), never on the
    /// audio thread.
    pub(crate) fn bake(&mut self, offset: f64, length: f64) {
        if let Some(pattern) = self.pattern.as_ref() {
            let cached_haps = bake_cycles(pattern, offset, length);
            self.glide = Arc::new(GlideBake::new(&cached_haps, offset, length));
            self.cached_haps = cached_haps.into();
        }
    }
}

/// Bake the integer cycles the ribbon window `[offset, offset+length)` touches
/// — `[floor(offset), ceil(offset+length))` — into one `SeqCycleStorage` per
/// cycle (`cached_haps[i]` holds cycle `floor(offset) + i`). Runs on the main
/// thread, so allocation here is fine; the audio thread only ever reads the
/// result.
fn bake_cycles(pattern: &Pattern<SeqValue>, offset: f64, length: f64) -> Vec<SeqCycleStorage> {
    let base = offset.floor() as i64;
    let end = (offset + length).ceil() as i64; // exclusive
    let count = (end - base).max(0) as usize;
    let mut bump = bumpalo::Bump::new();
    let mut cached_haps: Vec<SeqCycleStorage> = Vec::with_capacity(count);
    for i in 0..count {
        let cycle = base + i as i64;
        let mut storage = SeqCycleStorage::with_capacity(
            MIN_HAPS_CAP_HINT,
            MIN_HAPS_CAP_HINT * SPANS_RESERVE_PER_HAP,
        );
        populate_cycle_storage(pattern, cycle, &mut bump, &mut storage);
        cached_haps.push(storage);
    }
    cached_haps
}

// deserr implementation: reads any `SeqPatternSource` shape through its serde
// form, then lowers it.
impl<E: DeserializeError> Deserr<E> for SeqPatternParam {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> Result<Self, E> {
        let json = value_to_json(value);
        let parsed: SeqPatternSource = serde_json::from_value(json.clone()).map_err(|e| {
            let preview = serde_json::to_string(&json)
                .ok()
                .map(|s| {
                    let mut t: String = s.chars().take(4000).collect();
                    if s.len() > 4000 {
                        t.push_str("...");
                    }
                    t
                })
                .unwrap_or_else(|| "<unserializable>".to_string());
            deserr::take_cf_content(E::error::<V>(
                None,
                ErrorKind::Unexpected {
                    msg: format!("invalid seq pattern payload: {e}\n  payload: {preview}"),
                },
                location,
            ))
        })?;
        Self::from_source(parsed).map_err(|e| {
            deserr::take_cf_content(E::error::<V>(
                None,
                ErrorKind::Unexpected { msg: e },
                location,
            ))
        })
    }
}

impl Connect for SeqPatternParam {
    fn apply_default_connections(&mut self) {}
    fn connect(&mut self, _patch: &Patch) {}
    fn collect_cables(&self, _sink: &mut Vec<modular_runtime::types::CableSource>) {}
    fn collect_lane_cables(&self, _sink: &mut Vec<modular_runtime::types::CableSource>) {}
    fn inject_index_ptr(&mut self, _ptr: *const std::cell::Cell<usize>) {}
    fn expand_lanes(&mut self, _expansion: &modular_runtime::types::LaneExpansion) {}
    fn mark_glides(
        &mut self,
        _old: Option<&Self>,
        _generation: u64,
        _ids: &dyn modular_runtime::types::PreviousIds,
    ) {
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use modular_pattern::Fraction;

    #[test]
    fn kit_hits_match_only_on_their_own_lane() {
        let hit = |lane| SeqValue::from_atom(&AtomValue::Kit(lane)).unwrap();
        assert!(hit(1).same_pitch(&hit(1)));
        assert!(!hit(0).same_pitch(&hit(1)));
        assert!(!hit(0).same_pitch(&SeqValue::voltage(0.0)));
    }

    /// `inner.scale(scale)`.
    fn scale_src(inner: SeqPatternSource, scale: String) -> SeqPatternSource {
        SeqPatternSource::Scale(ScalePatternPayload {
            kind: ScaleKindTag::ScalePattern,
            pattern: Box::new(inner),
            scale,
        })
    }

    /// `inner.trans.<mode>(rhs)`.
    fn trans_src(
        inner: SeqPatternSource,
        rhs: ParsedPatternPayload,
        mode: SpAlignmentMode,
    ) -> SeqPatternSource {
        SeqPatternSource::Trans(TransPatternPayload {
            kind: TransKindTag::TransPattern,
            pattern: Box::new(inner),
            rhs,
            mode,
        })
    }

    #[test]
    fn test_scale_no_chain_two_atoms() {
        let p = ParsedPatternPayload::parse_for_test("0 1");
        let payload = scale_src(SeqPatternSource::Single(p), "c(maj)".to_string());
        let parsed = SeqPatternParam::from_source(payload).unwrap();
        let pattern = parsed.pattern().expect("should have pattern");
        let haps = pattern.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(haps.len(), 2, "expected 2 haps");
        // Degrees 0 and 1 in C major → voltages 0 and 2/12.
        let v: Vec<f64> = haps.iter().map(|h| h.value.to_voltage().unwrap()).collect();
        assert!((v[0] - 0.0).abs() < 1e-9);
        assert!((v[1] - 2.0 / 12.0).abs() < 1e-9);
    }

    #[test]
    fn test_scale_chord_degrees_step_through_chord_tones() {
        let degrees = |scale: &str| -> Vec<f64> {
            let payload = scale_src(
                SeqPatternSource::Single(ParsedPatternPayload::parse_for_test("0 1 2 3 4 5")),
                scale.to_string(),
            );
            let parsed = SeqPatternParam::from_source(payload).unwrap();
            parsed
                .pattern()
                .unwrap()
                .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
                .iter()
                .map(|h| (h.value.to_voltage().unwrap() * 12.0).round())
                .collect()
        };
        assert_eq!(degrees("c:M7"), [0.0, 4.0, 7.0, 11.0, 12.0, 16.0]);
        // A 9th chord spans past the octave, so it repeats every two octaves.
        assert_eq!(degrees("c:9"), [0.0, 4.0, 7.0, 10.0, 14.0, 24.0]);
        assert_eq!(degrees("c:m7b9"), [0.0, 3.0, 7.0, 10.0, 13.0, 24.0]);
        // An inverted triad steps up from its lowest note.
        assert_eq!(degrees("c:M^1"), [4.0, 7.0, 12.0, 16.0, 19.0, 24.0]);
    }

    #[test]
    fn test_scale_invalid_scale_is_rejected() {
        let payload = scale_src(
            SeqPatternSource::Single(ParsedPatternPayload::parse_for_test("0")),
            "c(maj7)".to_string(),
        );
        assert!(SeqPatternParam::from_source(payload).is_err());
    }

    #[test]
    fn test_scale_trans_in() {
        let l = ParsedPatternPayload::parse_for_test("0 1");
        let r = ParsedPatternPayload::parse_for_test("1");
        let payload = scale_src(
            trans_src(SeqPatternSource::Single(l), r, SpAlignmentMode::In),
            "c(maj)".to_string(),
        );
        let parsed = SeqPatternParam::from_source(payload).unwrap();
        let pattern = parsed.pattern().expect("should have pattern");
        let haps = pattern.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(haps.len(), 2, "expected 2 haps");
        // Left degrees [0, 1] + right degree 1 → [1, 2] → voltages 2/12, 4/12.
        let v: Vec<f64> = haps.iter().map(|h| h.value.to_voltage().unwrap()).collect();
        assert!((v[0] - 2.0 / 12.0).abs() < 1e-9, "v[0]={}", v[0]);
        assert!((v[1] - 4.0 / 12.0).abs() < 1e-9, "v[1]={}", v[1]);
    }

    /// Semitones above C4 of each hap in the first cycle of `source`.
    fn cycle_semitones(source: SeqPatternSource) -> Vec<f64> {
        SeqPatternParam::from_source(source)
            .unwrap()
            .pattern()
            .unwrap()
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
            .iter()
            .map(|h| h.value.to_voltage().unwrap() * 12.0)
            .collect()
    }

    fn assert_semitones(actual: &[f64], expected: &[f64]) {
        assert_eq!(actual.len(), expected.len(), "{actual:?} vs {expected:?}");
        for (a, e) in actual.iter().zip(expected) {
            assert!((a - e).abs() < 1e-9, "{actual:?} vs {expected:?}");
        }
    }

    #[test]
    fn test_scale_altered_degrees_leave_the_scale() {
        // C major degrees 0, 2, 6, -7 → C, E, B, C3; altered → C#, D#, C5, B2.
        let semis = cycle_semitones(scale_src(
            single_source("0+ 2- 6+ -7-"),
            "c(maj)".to_string(),
        ));
        assert_semitones(&semis, &[1.0, 3.0, 12.0, -13.0]);
        let semis = cycle_semitones(scale_src(single_source("4++ 4---"), "c(maj)".to_string()));
        assert_semitones(&semis, &[9.0, 4.0]);
    }

    #[test]
    fn test_scale_trans_moves_the_degree_and_keeps_the_alteration() {
        // Degree 2- is E♭; trans by 1 degree moves to F, then lowers to E.
        let l = ParsedPatternPayload::parse_for_test("2-");
        let r = ParsedPatternPayload::parse_for_test("1");
        let source = trans_src(
            scale_src(SeqPatternSource::Single(l), "c(maj)".to_string()),
            r,
            SpAlignmentMode::In,
        );
        assert_semitones(&cycle_semitones(source), &[4.0]);

        // An altered trans step alters every note it lands on.
        let l = ParsedPatternPayload::parse_for_test("0 2");
        let r = ParsedPatternPayload::parse_for_test("0+");
        let source = trans_src(
            scale_src(SeqPatternSource::Single(l), "c(maj)".to_string()),
            r,
            SpAlignmentMode::In,
        );
        assert_semitones(&cycle_semitones(source), &[1.0, 5.0]);
    }

    #[test]
    fn test_scale_altered_degree_follows_the_tuning() {
        // The just major third lowered one step is the just minor third.
        let semis = cycle_semitones(scale_src(
            single_source("2-"),
            "c(just 0 2 4 5 7 9 11)".to_string(),
        ));
        assert_semitones(&semis, &[12.0 * 1.2_f64.log2()]);
    }

    #[test]
    fn test_altered_atom_outside_a_scale_is_rejected() {
        let scaled = || scale_src(single_source("0 2"), "c(maj)".to_string());
        for source in [
            single_source("0 2+"),
            SeqPatternSource::Struct(struct_payload("1 1-", scaled())),
            SeqPatternSource::Fast(fast_payload("2+", scaled())),
        ] {
            let err = SeqPatternParam::from_source(source).unwrap_err();
            assert!(err.to_string().contains("space before"), "{err}");
        }
    }

    #[test]
    fn test_baked_haps_sorted_by_part_begin() {
        // Stack layers query one after another, so the raw hap order is not
        // time order; `Seq::update` binary-searches each cycle by `part_begin`.
        let mut param = SeqPatternParam::from_source(SeqPatternSource::Single(
            ParsedPatternPayload::parse_for_test("<0 1 2>*8, c3(3,8) e3@3 g3, [c4|d4]*5"),
        ))
        .unwrap();
        param.bake(0.0, 6.0);
        for storage in param.cached_haps().iter() {
            assert!(storage.haps.len() > 1);
            assert!(
                storage
                    .haps
                    .windows(2)
                    .all(|w| w[0].part_begin <= w[1].part_begin),
                "baked haps out of part_begin order"
            );
        }
    }

    // ===== $arrange tests =====

    fn scale_source(src: &str, scale: &str) -> SeqPatternSource {
        scale_src(
            SeqPatternSource::Single(ParsedPatternPayload::parse_for_test(src)),
            scale.to_string(),
        )
    }

    fn single_source(src: &str) -> SeqPatternSource {
        SeqPatternSource::Single(ParsedPatternPayload::parse_for_test(src))
    }

    /// A two-source `$(a).scale(scale).trans(b)` — both sources are active
    /// within every cycle (combined), so its `per_source` has two entries
    /// highlighting at pattern_idx 0 and 1.
    fn scale_source_2(a: &str, b: &str, scale: &str) -> SeqPatternSource {
        scale_src(
            trans_src(
                SeqPatternSource::Single(ParsedPatternPayload::parse_for_test(a)),
                ParsedPatternPayload::parse_for_test(b),
                SpAlignmentMode::In,
            ),
            scale.to_string(),
        )
    }

    fn section(cycles: f64, pattern: SeqPatternSource) -> ArrangeSectionPayload {
        ArrangeSectionPayload {
            cycles: SectionCycles::Finite(cycles),
            pattern,
        }
    }

    fn arrange_payload(sections: Vec<ArrangeSectionPayload>) -> ArrangePatternPayload {
        ArrangePatternPayload {
            kind: ArrangeKindTag::ArrangePattern,
            sections,
        }
    }

    fn cycle_voltages(param: &SeqPatternParam, cycle: i64) -> Vec<f64> {
        param
            .pattern()
            .expect("pattern")
            .query_arc(
                Fraction::from_integer(cycle),
                Fraction::from_integer(cycle + 1),
            )
            .into_iter()
            .filter(|h| h.has_onset())
            .filter_map(|h| h.value.to_voltage())
            .collect()
    }

    fn approx_eq(a: &[f64], b: &[f64]) -> bool {
        a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-9)
    }

    #[test]
    fn test_arrange_switches_scale_per_section() {
        // [2, "0 2 4" @ c major], [2, "0 2 4" @ a minor] — same degrees, but each
        // section resolves through its own scale, so the voltages differ.
        let payload = arrange_payload(vec![
            section(2.0, scale_source("0 2 4", "c(maj)")),
            section(2.0, scale_source("0 2 4", "a(min)")),
        ]);
        let param = SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).unwrap();

        // c major degrees 0,2,4 → 0, 4/12, 7/12 V.
        let c_major = cycle_voltages(&param, 0);
        assert!(
            approx_eq(&c_major, &[0.0, 4.0 / 12.0, 7.0 / 12.0]),
            "c major section voltages: {c_major:?}"
        );
        // The pattern has no slow elements, so both cycles of a section match.
        assert!(approx_eq(&cycle_voltages(&param, 1), &c_major));
        let a_minor = cycle_voltages(&param, 2);
        assert!(approx_eq(&cycle_voltages(&param, 3), &a_minor));
        // Different scales → different voltages at the section seam.
        assert!(
            !approx_eq(&c_major, &a_minor),
            "expected scale switch at cycle 2, got {c_major:?} vs {a_minor:?}"
        );
        // Period 4: cycle 4 wraps to the c major section.
        assert!(approx_eq(&cycle_voltages(&param, 4), &c_major));
    }

    #[test]
    fn test_arrange_flat_per_source_and_offset_indices() {
        // Two single-source scale sections; the flat per_source list is their
        // sources in order, and each section's haps carry pattern indices
        // offset to their slot in that flat list.
        let payload = arrange_payload(vec![
            section(1.0, scale_source("0", "c(maj)")),
            section(1.0, scale_source("5", "c(maj)")),
        ]);
        let mut param = SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).unwrap();

        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["0", "5"], "flat per_source in section order");

        param.bake(0.0, 4.0);
        let storages = param.cached_haps();
        let pidx = |cycle: usize| -> Vec<u32> {
            storages[cycle]
                .span_arena
                .iter()
                .map(|s| s.pattern_idx)
                .collect()
        };
        assert!(
            pidx(0).iter().all(|&p| p == 0),
            "section 0 highlights at flat idx 0, got {:?}",
            pidx(0)
        );
        assert!(
            !pidx(1).is_empty() && pidx(1).iter().all(|&p| p == 1),
            "section 1 highlights offset to flat idx 1, got {:?}",
            pidx(1)
        );
    }

    #[test]
    fn test_arrange_baked_haps_carry_scale_switched_voltages() {
        // The audio thread reads `cached_haps`, not the live pattern. Bake the
        // two-scale arrangement and confirm the baked per-cycle storage (what
        // `Seq::update` consumes) carries c major in section 0 and a minor in
        // section 1 — i.e. the scale actually switches at the seam.
        let payload = arrange_payload(vec![
            section(2.0, scale_source("0 2 4", "c(maj)")),
            section(2.0, scale_source("0 2 4", "a(min)")),
        ]);
        let mut param = SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).unwrap();
        param.bake(0.0, 4.0);
        let storages = param.cached_haps();

        let baked_volts = |cycle: usize| -> Vec<f64> {
            storages[cycle]
                .haps
                .iter()
                .filter(|h| h.has_onset)
                .filter_map(|h| h.value.to_voltage())
                .collect()
        };

        let c_major = baked_volts(0);
        assert!(
            approx_eq(&c_major, &[0.0, 4.0 / 12.0, 7.0 / 12.0]),
            "baked c major voltages: {c_major:?}"
        );
        assert!(
            approx_eq(&baked_volts(1), &c_major),
            "section 0 spans cycles 0..2"
        );
        assert!(
            !approx_eq(&baked_volts(2), &c_major),
            "baked storage must switch scale at the section seam"
        );
        assert!(
            approx_eq(&baked_volts(3), &baked_volts(2)),
            "section 1 spans cycles 2..4"
        );
    }

    #[test]
    fn test_arrange_nests() {
        // A section may itself be an arrange. per_source flattens depth-first
        // in section order: "0", then the nested arrange's "7" and "c4".
        let nested = SeqPatternSource::Arrange(arrange_payload(vec![
            section(1.0, scale_source("7", "c(maj)")),
            section(1.0, single_source("c4")),
        ]));
        let payload = arrange_payload(vec![
            section(2.0, scale_source("0", "c(maj)")),
            section(2.0, nested),
        ]);
        let param = SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).unwrap();

        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(
            sources,
            vec!["0", "7", "c4"],
            "nested per_source flattens in order"
        );
        // Builds a queryable pattern across the whole period.
        assert_eq!(cycle_voltages(&param, 0).len(), 1);
    }

    #[test]
    fn test_arrange_infinity_tail_loops_last_section() {
        // [2, "c4"], [Infinity, "e4"] — c4 for cycles 0..2, e4 forever after.
        let payload = ArrangePatternPayload {
            kind: ArrangeKindTag::ArrangePattern,
            sections: vec![
                section(2.0, single_source("c4")),
                ArrangeSectionPayload {
                    cycles: SectionCycles::Infinite(InfinityTag::Infinity),
                    pattern: single_source("e4"),
                },
            ],
        };
        let param = SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).unwrap();

        let c4 = cycle_voltages(&param, 0);
        assert!(approx_eq(&cycle_voltages(&param, 1), &c4));
        let e4 = cycle_voltages(&param, 2);
        assert!(!approx_eq(&c4, &e4), "tail section differs from prefix");
        // The tail loops forever — far-future cycles still play e4.
        assert!(approx_eq(&cycle_voltages(&param, 5), &e4));
        assert!(approx_eq(&cycle_voltages(&param, 100), &e4));
    }

    #[test]
    fn test_arrange_rejects_bad_cycle_counts() {
        // Non-integer, zero, and negative finite counts are rejected.
        for bad in [2.5, 0.0, -1.0] {
            let payload = arrange_payload(vec![section(bad, single_source("c4"))]);
            assert!(
                SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).is_err(),
                "cycle count {bad} should be rejected"
            );
        }
        // Empty arrangement is rejected.
        assert!(
            SeqPatternParam::from_source(SeqPatternSource::Arrange(arrange_payload(vec![])))
                .is_err()
        );
    }

    #[test]
    fn test_arrange_rejects_infinity_not_last() {
        let payload = ArrangePatternPayload {
            kind: ArrangeKindTag::ArrangePattern,
            sections: vec![
                ArrangeSectionPayload {
                    cycles: SectionCycles::Infinite(InfinityTag::Infinity),
                    pattern: single_source("c4"),
                },
                section(2.0, single_source("e4")),
            ],
        };
        assert!(
            SeqPatternParam::from_source(SeqPatternSource::Arrange(payload)).is_err(),
            "an Infinity section before the end must be rejected"
        );
    }

    #[test]
    fn test_arrange_wire_json_dispatches_to_arrange_variant() {
        // The untagged `SeqPatternSource` (the same serde dispatch the deserr
        // path runs) must pick `Arrange` for an `__kind: "ArrangePattern"`
        // payload, with a nested scale-pattern section and the `"Infinity"` sentinel.
        let c4 = serde_json::to_value(ParsedPatternPayload::parse_for_test("c4")).unwrap();
        let degrees = serde_json::to_value(ParsedPatternPayload::parse_for_test("0 2 4")).unwrap();
        let sp = serde_json::json!({
            "__kind": "ScalePattern",
            "pattern": degrees,
            "scale": "a(min)"
        });
        let json = serde_json::json!({
            "__kind": "ArrangePattern",
            "sections": [
                { "cycles": 2, "pattern": c4 },
                { "cycles": "Infinity", "pattern": sp }
            ]
        });

        let parsed: SeqPatternSource =
            serde_json::from_value(json).expect("arrange wire json should parse");
        let arrange = match parsed {
            SeqPatternSource::Arrange(a) => a,
            other => panic!("expected Arrange variant, got {other:?}"),
        };
        assert_eq!(arrange.sections.len(), 2);
        assert!(matches!(
            arrange.sections[0].cycles,
            SectionCycles::Finite(n) if (n - 2.0).abs() < 1e-9
        ));
        assert!(matches!(
            arrange.sections[1].cycles,
            SectionCycles::Infinite(_)
        ));
        // And it lowers into a usable param.
        let param = SeqPatternParam::from_source(SeqPatternSource::Arrange(arrange)).unwrap();
        assert!(param.is_multi_source());
        assert_eq!(param.per_source().len(), 2);
    }

    // ===== .fast / .slow tests =====

    // String-factor helpers build a `Pattern` factor (a highlightable source);
    // `*_const_payload` build a `Const` factor (no source).
    fn fast_payload(factor: &str, pattern: SeqPatternSource) -> FastPatternPayload {
        FastPatternPayload {
            kind: FastKindTag::FastPattern,
            pattern: Box::new(pattern),
            factor: FactorPayload::Pattern(ParsedPatternPayload::parse_for_test(factor)),
        }
    }

    fn slow_payload(factor: &str, pattern: SeqPatternSource) -> SlowPatternPayload {
        SlowPatternPayload {
            kind: SlowKindTag::SlowPattern,
            pattern: Box::new(pattern),
            factor: FactorPayload::Pattern(ParsedPatternPayload::parse_for_test(factor)),
        }
    }

    fn fast_const_payload(factor: f64, pattern: SeqPatternSource) -> FastPatternPayload {
        FastPatternPayload {
            kind: FastKindTag::FastPattern,
            pattern: Box::new(pattern),
            factor: FactorPayload::Const(factor),
        }
    }

    fn slow_const_payload(factor: f64, pattern: SeqPatternSource) -> SlowPatternPayload {
        SlowPatternPayload {
            kind: SlowKindTag::SlowPattern,
            pattern: Box::new(pattern),
            factor: FactorPayload::Const(factor),
        }
    }

    #[test]
    fn test_fast_doubles_onset_count() {
        // "c4 e4" has two onsets per cycle; fast(2) packs the pattern twice → 4.
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload(
            "2",
            single_source("c4 e4"),
        )))
        .unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 4);
    }

    #[test]
    fn test_fast_single_source_keys_highlights_by_pattern_index() {
        // Highlight contract: the TS factory registers a `.fast`/`.slow` wrapper's
        // spans under `pattern.0` (like `.trans`/`$arrange`), so the param must be
        // multi-source even when wrapping a single `$` with a constant factor
        // (one source) — otherwise `get_state` would key the active highlight
        // under `pattern` and never match.
        let fast = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_const_payload(
            2.0,
            single_source("c4 e4"),
        )))
        .unwrap();
        assert_eq!(fast.per_source().len(), 1, "a const factor adds no source");
        assert!(
            fast.is_multi_source(),
            "fast must key highlights by pattern.0"
        );
    }

    #[test]
    fn test_fast_const_factor_is_not_a_highlightable_source() {
        // `.fast(2)` (a number) is a constant: it doubles the pattern but adds no
        // per_source entry and contributes no span context, so only the wrapped
        // pattern (idx 0) highlights — never the bare number.
        let mut param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_const_payload(
            2.0,
            single_source("c4 e4"),
        )))
        .unwrap();
        assert_eq!(
            cycle_voltages(&param, 0).len(),
            4,
            "const factor still doubles"
        );
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["c4 e4"], "no factor source is added");

        param.bake(0.0, 1.0);
        let pidxs: std::collections::BTreeSet<u32> = param.cached_haps()[0]
            .span_arena
            .iter()
            .map(|s| s.pattern_idx)
            .collect();
        assert_eq!(
            pidxs,
            std::collections::BTreeSet::from([0]),
            "only the wrapped pattern highlights (idx 0), got {pidxs:?}"
        );
    }

    #[test]
    fn test_slow_stretches_across_cycles() {
        // slow(2) stretches "c4 e4" over two cycles: c4 in cycle 0, e4 in cycle 1.
        let param = SeqPatternParam::from_source(SeqPatternSource::Slow(slow_payload(
            "2",
            single_source("c4 e4"),
        )))
        .unwrap();
        let c0 = cycle_voltages(&param, 0);
        let c1 = cycle_voltages(&param, 1);
        assert_eq!(c0.len(), 1, "cycle 0 holds a single onset, got {c0:?}");
        assert_eq!(c1.len(), 1, "cycle 1 holds a single onset, got {c1:?}");
        assert!(
            (c0[0] - c1[0]).abs() > 1e-9,
            "the two cycles play different notes, got {c0:?} vs {c1:?}"
        );
    }

    #[test]
    fn test_fast_accepts_patterned_factor() {
        // Mirrors strudel's `pure('a').fast(sequence(1, 4))` → 3 events in cycle 0:
        // the ×1 half contributes one, the ×4 half contributes two.
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload(
            "1 4",
            single_source("c4"),
        )))
        .unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 3);
    }

    #[test]
    fn test_fast_zero_factor_is_silence() {
        // Lenient edge behavior (mirrors the in-string `*0`): factor 0 → silence.
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload(
            "0",
            single_source("c4 e4"),
        )))
        .unwrap();
        assert!(
            cycle_voltages(&param, 0).is_empty(),
            "fast(0) produces no haps"
        );
    }

    #[test]
    fn test_fast_negative_factor_is_silence() {
        // A negative factor reverses the query span, and reversed spans yield no
        // haps — so `.fast(-2)` is silence, not reversed playback. Pins the
        // documented non-positive-factor behavior so the docs can't drift.
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_const_payload(
            -2.0,
            single_source("c4 e4"),
        )))
        .unwrap();
        assert!(
            cycle_voltages(&param, 0).is_empty(),
            "fast(-2) produces no haps"
        );
    }

    #[test]
    fn test_slow_negative_factor_is_silence() {
        // The slow side mirrors fast: a negative factor yields silence.
        let param = SeqPatternParam::from_source(SeqPatternSource::Slow(slow_const_payload(
            -2.0,
            single_source("c4 e4"),
        )))
        .unwrap();
        assert!(
            cycle_voltages(&param, 0).is_empty(),
            "slow(-2) produces no haps"
        );
    }

    #[test]
    fn test_fast_pattern_negative_factor_is_silence() {
        // The pattern-string factor path mirrors the const path: a negative
        // factor (`.fast("-2")`) reverses the query span and yields silence,
        // matching the const-factor and zero-factor cases.
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload(
            "-2",
            single_source("c4 e4"),
        )))
        .unwrap();
        assert!(
            cycle_voltages(&param, 0).is_empty(),
            "fast(\"-2\") produces no haps"
        );
    }

    #[test]
    fn test_fast_per_source_appends_factor_after_inner() {
        // The wrapped pattern's per_source flows through, then the factor is
        // appended as its own highlightable source: `["0", "5", "2"]`. The
        // factory keys these by `pattern.0` / `pattern.1` / `pattern.2`.
        let arr = SeqPatternSource::Arrange(arrange_payload(vec![
            section(1.0, scale_source("0", "c(maj)")),
            section(1.0, scale_source("5", "c(maj)")),
        ]));
        let param =
            SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload("2", arr))).unwrap();
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["0", "5", "2"]);
        assert!(param.is_multi_source());
    }

    #[test]
    fn test_fast_factor_is_a_highlightable_source() {
        // `$("c4 e4").fast("2 4")`: the factor "2 4" is the last per_source
        // entry, and baking the cycle proves the active factor atoms light up
        // at the factor's flat slot (pattern_idx == inner source count == 1).
        let mut param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload(
            "2 4",
            single_source("c4 e4"),
        )))
        .unwrap();
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["c4 e4", "2 4"]);

        param.bake(0.0, 1.0);
        let pidxs: std::collections::BTreeSet<u32> = param.cached_haps()[0]
            .span_arena
            .iter()
            .map(|s| s.pattern_idx)
            .collect();
        // Inner notes highlight at idx 0; the active factor atom at idx 1.
        assert!(pidxs.contains(&0), "inner pattern highlights at idx 0");
        assert!(
            pidxs.contains(&1),
            "factor atoms highlight at their slot idx 1, got {pidxs:?}"
        );
    }

    #[test]
    fn test_fast_factor_slot_equals_multi_source_inner_count() {
        // `$("0 2 4").scale(...).trans("0 5").fast("2 4")`: the wrapped pattern is a
        // *two-source* scale pattern, both active within every cycle. The factor's
        // highlightable slot must therefore be the inner source COUNT (2), not a
        // fixed 1 — `lower_fast` passes `inner.per_source.len()` as the offset.
        // Baking a cycle proves all three sources light up at their flat slots:
        // the two inner sources at idx 0 and 1, and the factor "2 4" at idx 2.
        let inner = scale_source_2("0 2 4", "0 5", "c(maj)");
        let mut param =
            SeqPatternParam::from_source(SeqPatternSource::Fast(fast_payload("2 4", inner)))
                .unwrap();

        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["0 2 4", "0 5", "2 4"]);

        param.bake(0.0, 1.0);
        let pidxs: std::collections::BTreeSet<u32> = param.cached_haps()[0]
            .span_arena
            .iter()
            .map(|s| s.pattern_idx)
            .collect();
        assert_eq!(
            pidxs,
            std::collections::BTreeSet::from([0, 1, 2]),
            "inner sources highlight at idx 0/1, factor at idx 2 (== inner count), got {pidxs:?}"
        );
    }

    #[test]
    fn test_fast_rejects_empty_factor() {
        let payload = fast_payload("  ", single_source("c4"));
        assert!(SeqPatternParam::from_source(SeqPatternSource::Fast(payload)).is_err());
    }

    #[test]
    fn test_fast_wire_json_dispatches_to_fast_variant() {
        // The untagged `SeqPatternSource` must pick `Fast` for an
        // `__kind: "FastPattern"` payload, with the inner pattern and factor
        // embedded as parsed-pattern payloads.
        let inner = serde_json::to_value(ParsedPatternPayload::parse_for_test("c4 e4")).unwrap();
        let factor = serde_json::to_value(ParsedPatternPayload::parse_for_test("2")).unwrap();
        let json = serde_json::json!({
            "__kind": "FastPattern",
            "pattern": inner,
            "factor": factor,
        });
        let parsed: SeqPatternSource =
            serde_json::from_value(json).expect("fast wire json should parse");
        let fast = match parsed {
            SeqPatternSource::Fast(f) => f,
            other => panic!("expected Fast variant, got {other:?}"),
        };
        // And it lowers into a usable, doubled param.
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast)).unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 4);
    }

    #[test]
    fn test_fast_wire_numeric_factor_is_const() {
        // A bare JSON number for `factor` deserializes as `FactorPayload::Const`
        // (the untagged enum tries `Const(f64)` before `Pattern`), so the factor
        // is a constant with no highlightable source.
        let inner = serde_json::to_value(ParsedPatternPayload::parse_for_test("c4 e4")).unwrap();
        let json = serde_json::json!({
            "__kind": "FastPattern",
            "pattern": inner,
            "factor": 2,
        });
        let parsed: SeqPatternSource =
            serde_json::from_value(json).expect("fast wire json should parse");
        let fast = match parsed {
            SeqPatternSource::Fast(f) => f,
            other => panic!("expected Fast variant, got {other:?}"),
        };
        assert!(matches!(fast.factor, FactorPayload::Const(n) if (n - 2.0).abs() < 1e-9));
        let param = SeqPatternParam::from_source(SeqPatternSource::Fast(fast)).unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 4);
        assert_eq!(param.per_source().len(), 1, "const factor adds no source");
    }

    #[test]
    fn test_slow_wire_json_dispatches_to_slow_variant() {
        let inner = serde_json::to_value(ParsedPatternPayload::parse_for_test("c4")).unwrap();
        let factor = serde_json::to_value(ParsedPatternPayload::parse_for_test("2")).unwrap();
        let json = serde_json::json!({
            "__kind": "SlowPattern",
            "pattern": inner,
            "factor": factor,
        });
        let parsed: SeqPatternSource =
            serde_json::from_value(json).expect("slow wire json should parse");
        assert!(matches!(parsed, SeqPatternSource::Slow(_)));
    }

    #[test]
    fn test_fast_slow_chain_round_trips() {
        // `.fast(3).slow(3)` nests a Slow around a Fast; the net onset count
        // returns to the un-sped pattern's two onsets per cycle.
        let inner = single_source("c4 e4");
        let fast = SeqPatternSource::Fast(fast_payload("3", inner));
        let param =
            SeqPatternParam::from_source(SeqPatternSource::Slow(slow_payload("3", fast))).unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 2);
    }

    // ===== .struct / .beat tests =====

    fn struct_payload(bool_pattern: &str, pattern: SeqPatternSource) -> StructPatternPayload {
        StructPatternPayload {
            kind: StructKindTag::StructPattern,
            pattern: Box::new(pattern),
            bool_pattern: ParsedPatternPayload::parse_for_test(bool_pattern),
        }
    }

    fn beat_payload(
        t: FactorPayload,
        div: FactorPayload,
        pattern: SeqPatternSource,
    ) -> BeatPatternPayload {
        BeatPatternPayload {
            kind: BeatKindTag::BeatPattern,
            pattern: Box::new(pattern),
            t,
            div,
        }
    }

    fn factor_str(source: &str) -> FactorPayload {
        FactorPayload::Pattern(ParsedPatternPayload::parse_for_test(source))
    }

    #[test]
    fn test_struct_takes_timing_from_bool_pattern() {
        // "c4 e4" sampled through "x ~ x x": 4 slots, slot 1 a rest; slots 2
        // and 3 both fall in e4's half of the source.
        let param = SeqPatternParam::from_source(SeqPatternSource::Struct(struct_payload(
            "x ~ x x",
            single_source("c4 e4"),
        )))
        .unwrap();
        let e4 = 4.0 / 12.0;
        assert!(approx_eq(&cycle_voltages(&param, 0), &[0.0, e4, e4]));
        let all_haps = param
            .pattern()
            .unwrap()
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(all_haps.len(), 4, "the falsy slot still emits a rest hap");
        assert!(matches!(all_haps[1].value, SeqValue::Rest));
    }

    #[test]
    fn test_struct_accepts_numeric_bool_atoms() {
        // "1 0 1 1" is the numeric spelling of "x ~ x x" minus the rest/zero
        // distinction: 0 is falsy, so both lower to the same onsets.
        let param = SeqPatternParam::from_source(SeqPatternSource::Struct(struct_payload(
            "1 0 1 1",
            single_source("c4 e4"),
        )))
        .unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 3);
    }

    #[test]
    fn test_struct_bool_pattern_alternates_per_cycle() {
        // The <x ~> slot fires on even cycles only.
        let param = SeqPatternParam::from_source(SeqPatternSource::Struct(struct_payload(
            "x ~ <x ~>",
            single_source("c4 e4"),
        )))
        .unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 2);
        assert_eq!(cycle_voltages(&param, 1).len(), 1);
    }

    #[test]
    fn test_struct_bool_pattern_is_a_highlightable_source() {
        // The bool pattern is appended after the wrapped pattern's sources and
        // its active slot lights up at its flat slot (pattern_idx == 1).
        let mut param = SeqPatternParam::from_source(SeqPatternSource::Struct(struct_payload(
            "x ~ x x",
            single_source("c4 e4"),
        )))
        .unwrap();
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["c4 e4", "x ~ x x"]);
        assert!(param.is_multi_source());

        param.bake(0.0, 1.0);
        let pidxs: std::collections::BTreeSet<u32> = param.cached_haps()[0]
            .span_arena
            .iter()
            .map(|s| s.pattern_idx)
            .collect();
        assert_eq!(
            pidxs,
            std::collections::BTreeSet::from([0, 1]),
            "source highlights at idx 0, bool pattern at idx 1, got {pidxs:?}"
        );
    }

    #[test]
    fn test_struct_rejects_empty_bool_pattern() {
        let payload = struct_payload("  ", single_source("c4"));
        assert!(SeqPatternParam::from_source(SeqPatternSource::Struct(payload)).is_err());
    }

    #[test]
    fn test_struct_wire_json_dispatches_to_struct_variant() {
        let inner = serde_json::to_value(ParsedPatternPayload::parse_for_test("c4 e4")).unwrap();
        let bools = serde_json::to_value(ParsedPatternPayload::parse_for_test("x ~ x x")).unwrap();
        let json = serde_json::json!({
            "__kind": "StructPattern",
            "pattern": inner,
            "bool_pattern": bools,
        });
        let parsed: SeqPatternSource =
            serde_json::from_value(json).expect("struct wire json should parse");
        let payload = match parsed {
            SeqPatternSource::Struct(s) => s,
            other => panic!("expected Struct variant, got {other:?}"),
        };
        let param = SeqPatternParam::from_source(SeqPatternSource::Struct(payload)).unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 3);
    }

    #[test]
    fn test_bare_x_atom_plays_as_zero() {
        let param = SeqPatternParam::from_source(single_source("x ~ x")).unwrap();
        assert_eq!(cycle_voltages(&param, 0), [0.0, 0.0]);
    }

    #[test]
    fn test_beat_places_onsets_at_listed_divisions() {
        // `$("c4").beat("0,7,10", 16)`: three 1/16-wide onsets per cycle.
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(beat_payload(
            factor_str("0,7,10"),
            FactorPayload::Const(16.0),
            single_source("c4"),
        )))
        .unwrap();
        let mut haps = param
            .pattern()
            .unwrap()
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        haps.sort_by(|a, b| a.part.begin.cmp(&b.part.begin));
        assert_eq!(haps.len(), 3);
        let expected = [(0i64, 1i64), (7, 8), (10, 11)];
        for (hap, (begin, end)) in haps.iter().zip(expected) {
            assert!(hap.has_onset());
            let whole = hap.whole.as_ref().unwrap();
            assert_eq!(whole.begin, Fraction::new(begin, 16));
            assert_eq!(whole.end, Fraction::new(end, 16));
            assert!(matches!(hap.value, SeqValue::Voltage { volts: v, .. } if v.abs() < 1e-9));
        }
    }

    #[test]
    fn test_beat_per_source_appends_string_args_in_t_div_order() {
        // String t and div each become a highlightable source, t first —
        // matching the TS factory's argument_spans order.
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(beat_payload(
            factor_str("0,7"),
            factor_str("<16 8>"),
            single_source("c4"),
        )))
        .unwrap();
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["c4", "0,7", "<16 8>"]);
        assert!(param.is_multi_source());
    }

    #[test]
    fn test_beat_const_args_add_no_sources() {
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(beat_payload(
            FactorPayload::Const(0.0),
            FactorPayload::Const(4.0),
            single_source("c4"),
        )))
        .unwrap();
        assert_eq!(param.per_source().len(), 1);
        assert!(param.is_multi_source(), "beat keys highlights by pattern.0");
        assert_eq!(cycle_voltages(&param, 0).len(), 1);
    }

    #[test]
    fn test_beat_zero_div_is_silence() {
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(beat_payload(
            FactorPayload::Const(0.0),
            FactorPayload::Const(0.0),
            single_source("c4"),
        )))
        .unwrap();
        assert!(cycle_voltages(&param, 0).is_empty());
    }

    #[test]
    fn test_beat_negative_t_is_silence() {
        // Strudel's _compress guard: a negative beat's slot lies before the
        // cycle start and produces no onset.
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(beat_payload(
            FactorPayload::Const(-1.0),
            FactorPayload::Const(16.0),
            single_source("c4"),
        )))
        .unwrap();
        assert!(cycle_voltages(&param, 0).is_empty());
    }

    #[test]
    fn test_beat_wire_json_dispatches_to_beat_variant() {
        let inner = serde_json::to_value(ParsedPatternPayload::parse_for_test("c4")).unwrap();
        let t = serde_json::to_value(ParsedPatternPayload::parse_for_test("0,7,10")).unwrap();
        let json = serde_json::json!({
            "__kind": "BeatPattern",
            "pattern": inner,
            "t": t,
            "div": 16,
        });
        let parsed: SeqPatternSource =
            serde_json::from_value(json).expect("beat wire json should parse");
        let payload = match parsed {
            SeqPatternSource::Beat(b) => b,
            other => panic!("expected Beat variant, got {other:?}"),
        };
        assert!(matches!(payload.div, FactorPayload::Const(n) if (n - 16.0).abs() < 1e-9));
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(payload)).unwrap();
        assert_eq!(cycle_voltages(&param, 0).len(), 3);
    }

    #[test]
    fn test_struct_beat_wrappers_chain() {
        // `.fast(2).struct("x ~ x x").beat("0,2", 4)` — wrappers nest through
        // lower_source, and per_source flattens in wrap order.
        let fast = SeqPatternSource::Fast(fast_payload("2", single_source("c4 e4")));
        let structured = SeqPatternSource::Struct(struct_payload("x ~ x x", fast));
        let param = SeqPatternParam::from_source(SeqPatternSource::Beat(beat_payload(
            factor_str("0,2"),
            FactorPayload::Const(4.0),
            structured,
        )))
        .unwrap();
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, vec!["c4 e4", "2", "x ~ x x", "0,2"]);
        assert_eq!(cycle_voltages(&param, 0).len(), 2);
    }

    #[test]
    fn test_from_payload_rejects_empty() {
        // Single-source $cycle($("")) — empty string is a hard error.
        assert!(
            SeqPatternParam::from_source(SeqPatternSource::Single(
                ParsedPatternPayload::parse_for_test("")
            ))
            .is_err()
        );
        // Whitespace-only is rejected the same way.
        assert!(
            SeqPatternParam::from_source(SeqPatternSource::Single(
                ParsedPatternPayload::parse_for_test("   ")
            ))
            .is_err()
        );
    }

    #[test]
    fn test_from_payload_rest_is_accepted() {
        // A rest `~` is a real atom, not empty — must parse fine.
        let parsed = SeqPatternParam::from_source(SeqPatternSource::Single(
            ParsedPatternPayload::parse_for_test("~"),
        ))
        .unwrap();
        assert!(parsed.pattern().is_some());
    }

    #[test]
    fn test_scale_pattern_rejects_empty_leftmost() {
        let payload = scale_src(
            SeqPatternSource::Single(ParsedPatternPayload::parse_for_test("")),
            "c(maj)".to_string(),
        );
        assert!(SeqPatternParam::from_source(payload).is_err());
    }

    #[test]
    fn test_scale_pattern_rejects_empty_chained_rhs() {
        // An empty source in a non-leftmost chain slot must error too.
        let payload = scale_src(
            trans_src(
                SeqPatternSource::Single(ParsedPatternPayload::parse_for_test("0 1")),
                ParsedPatternPayload::parse_for_test(""),
                SpAlignmentMode::In,
            ),
            "c(maj)".to_string(),
        );
        assert!(SeqPatternParam::from_source(payload).is_err());
    }

    #[test]
    fn test_scale_pattern_rejects_whitespace_source() {
        let payload = scale_src(
            SeqPatternSource::Single(ParsedPatternPayload::parse_for_test("   ")),
            "c(maj)".to_string(),
        );
        assert!(SeqPatternParam::from_source(payload).is_err());
    }

    #[test]
    fn test_scale_pattern_rest_is_accepted() {
        // A rest `~` source is valid (not empty).
        let payload = scale_src(
            SeqPatternSource::Single(ParsedPatternPayload::parse_for_test("~")),
            "c(maj)".to_string(),
        );
        let parsed = SeqPatternParam::from_source(payload).unwrap();
        assert!(parsed.pattern().is_some());
    }

    /// Semitones above C4 of each onset in cycle `cycle`, in time order.
    fn onset_semitones(param: &SeqPatternParam, cycle: i64) -> Vec<f64> {
        let mut haps = param.pattern().unwrap().query_arc(
            Fraction::from_integer(cycle),
            Fraction::from_integer(cycle + 1),
        );
        haps.retain(|h| h.has_onset());
        haps.sort_by(|a, b| a.part.begin.cmp(&b.part.begin));
        haps.iter()
            .map(|h| (h.value.to_voltage().unwrap() * 12.0).round())
            .collect()
    }

    fn parsed(src: &str) -> ParsedPatternPayload {
        ParsedPatternPayload::parse_for_test(src)
    }

    #[test]
    fn test_trans_survives_fast() {
        // `$("0 1").scale("c(maj)").trans("1").fast(2).trans("2")`
        let source = trans_src(
            SeqPatternSource::Fast(fast_const_payload(
                2.0,
                trans_src(
                    scale_src(single_source("0 1"), "c(maj)".to_string()),
                    parsed("1"),
                    SpAlignmentMode::In,
                ),
            )),
            parsed("2"),
            SpAlignmentMode::In,
        );
        let param = SeqPatternParam::from_source(source).unwrap();
        // Degrees 3 4 3 4 of C major.
        assert_eq!(onset_semitones(&param, 0), [5.0, 7.0, 5.0, 7.0]);
    }

    #[test]
    fn test_outer_scale_replaces_inner() {
        let inner = scale_src(single_source("0 2"), "c(maj)".to_string());
        let replaced =
            SeqPatternParam::from_source(scale_src(inner, "d(min)".to_string())).unwrap();
        let direct =
            SeqPatternParam::from_source(scale_src(single_source("0 2"), "d(min)".to_string()))
                .unwrap();
        assert_eq!(onset_semitones(&replaced, 0), onset_semitones(&direct, 0));
        assert_eq!(onset_semitones(&replaced, 0), [2.0, 5.0]);
    }

    #[test]
    fn test_trans_over_arrangement_keeps_each_section_scale() {
        let arrangement = SeqPatternSource::Arrange(arrange_payload(vec![
            section(1.0, scale_source("1", "c(maj)")),
            section(1.0, scale_source("1", "c(min)")),
        ]));
        let source = trans_src(arrangement, parsed("1"), SpAlignmentMode::In);
        let param = SeqPatternParam::from_source(source).unwrap();
        // Degree 2: E in C major, E flat in C minor.
        assert_eq!(onset_semitones(&param, 0), [4.0]);
        assert_eq!(onset_semitones(&param, 1), [3.0]);
    }

    #[test]
    fn test_scale_over_arrangement_scales_plain_sections() {
        let arrangement = SeqPatternSource::Arrange(arrange_payload(vec![
            section(1.0, single_source("0")),
            section(1.0, scale_source("0", "a(min)")),
        ]));
        let param =
            SeqPatternParam::from_source(scale_src(arrangement, "d(maj)".to_string())).unwrap();
        assert_eq!(onset_semitones(&param, 0), [2.0]);
        assert_eq!(onset_semitones(&param, 1), [2.0]);
    }

    #[test]
    fn test_scale_rejects_note_atoms() {
        let err =
            SeqPatternParam::from_source(scale_src(single_source("c4"), "c(maj)".to_string()))
                .unwrap_err();
        assert!(err.contains("note names"), "{err}");
        let arrangement = SeqPatternSource::Arrange(arrange_payload(vec![
            section(1.0, single_source("c4")),
            section(1.0, scale_source("0", "a(min)")),
        ]));
        assert!(
            SeqPatternParam::from_source(scale_src(arrangement, "c(maj)".to_string())).is_err()
        );
    }

    /// `$(lhs).trans(rhs)` on a pattern with no `.scale(...)`.
    fn plain_trans(lhs: &str, rhs: &str, mode: SpAlignmentMode) -> SeqPatternParam {
        SeqPatternParam::from_source(trans_src(single_source(lhs), parsed(rhs), mode)).unwrap()
    }

    /// The error `$("c4").trans(rhs)` lowers to.
    fn plain_trans_error(rhs: &str) -> String {
        SeqPatternParam::from_source(trans_src(
            single_source("c4"),
            parsed(rhs),
            SpAlignmentMode::In,
        ))
        .unwrap_err()
    }

    /// Every note in `cycle` in semitones from C4, lowest first.
    fn sorted_semitones(param: &SeqPatternParam, cycle: i64) -> Vec<f64> {
        let mut semis: Vec<f64> = cycle_voltages(param, cycle)
            .iter()
            .map(|v| (v * 12.0).round())
            .collect();
        semis.sort_by(f64::total_cmp);
        semis
    }

    /// Each step of cycle 0 in order: its semitones from C4, or `None` for a rest.
    fn steps(param: &SeqPatternParam) -> Vec<Option<f64>> {
        param
            .pattern()
            .unwrap()
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
            .iter()
            .map(|hap| match hap.value {
                SeqValue::Voltage { volts, .. } => Some((volts * 12.0).round()),
                SeqValue::Rest => None,
            })
            .collect()
    }

    #[test]
    fn test_trans_on_non_scale_pattern_shifts_note_names_by_semitones() {
        let param = plain_trans("c4 e4", "7", SpAlignmentMode::In);
        assert_eq!(onset_semitones(&param, 0), [7.0, 11.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_follows_the_rhs_pattern_in_time() {
        // +7 over the first half of the cycle, -12 over the second.
        let param = plain_trans("c4 e4 g4 b4", "7 -12", SpAlignmentMode::In);
        assert_eq!(onset_semitones(&param, 0), [7.0, 11.0, -5.0, -1.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_shifts_bare_numbers_as_volts_per_octave() {
        // 0 V is C4 and 1 V is C5, an octave (12 semitones) up.
        let param = plain_trans("0 1", "7", SpAlignmentMode::In);
        assert_eq!(sorted_semitones(&param, 0), [7.0, 19.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_shifts_hz_atoms_in_volts_per_octave() {
        // 440 Hz is A4, 9 semitones above C4; an octave up is 880 Hz.
        let param = plain_trans("440hz", "12", SpAlignmentMode::In);
        assert_eq!(sorted_semitones(&param, 0), [21.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_shifts_every_chord_voice() {
        let param = plain_trans("c4:M7", "2", SpAlignmentMode::In);
        assert_eq!(sorted_semitones(&param, 0), [2.0, 6.0, 9.0, 13.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_honours_squeeze() {
        let param = plain_trans("c4 g4", "0 4 7", SpAlignmentMode::Squeeze);
        assert_eq!(onset_semitones(&param, 0), [0.0, 4.0, 7.0, 7.0, 11.0, 14.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_with_stacked_rhs_builds_a_chord() {
        let param = plain_trans("c4", "0,4,7", SpAlignmentMode::In);
        assert_eq!(sorted_semitones(&param, 0), [0.0, 4.0, 7.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_with_euclidean_rhs_rests_between_hits() {
        let param = plain_trans("c4", "7(3,8)", SpAlignmentMode::Out);
        assert_eq!(
            steps(&param),
            [
                Some(7.0),
                None,
                None,
                Some(7.0),
                None,
                None,
                Some(7.0),
                None
            ]
        );
    }

    #[test]
    fn test_trans_on_non_scale_pattern_keeps_rests_in_the_pattern() {
        let param = plain_trans("c4 ~ e4", "7", SpAlignmentMode::In);
        assert_eq!(steps(&param), [Some(7.0), None, Some(11.0)]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rests_where_the_rhs_rests() {
        let param = plain_trans("c4 e4", "7 ~", SpAlignmentMode::In);
        assert_eq!(steps(&param), [Some(7.0), None]);
    }

    /// `$("c4").glide(0.25, "expo", "out").trans("5")`'s first note.
    fn glided_trans_note() -> SeqValue {
        let glided = SeqPatternSource::Glide(GlidePatternPayload {
            kind: GlideKindTag::GlidePattern,
            pattern: Box::new(single_source("c4")),
            length: FactorPayload::Const(0.25),
            curve: GlideCurve::Expo,
            mode: GlideMode::Out,
        });
        SeqPatternParam::from_source(trans_src(glided, parsed("5"), SpAlignmentMode::In))
            .unwrap()
            .pattern()
            .unwrap()
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))[0]
            .value
    }

    #[test]
    fn test_trans_on_non_scale_pattern_shifts_a_gliding_note() {
        let SeqValue::Voltage { volts, .. } = glided_trans_note() else {
            panic!("expected a note");
        };
        assert!((volts - 5.0 / 12.0).abs() < 1e-9, "volts={volts}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_keeps_glide_length() {
        let SeqValue::Voltage { glide, .. } = glided_trans_note() else {
            panic!("expected a note");
        };
        assert!((glide - 0.25).abs() < 1e-9, "glide={glide}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_keeps_glide_ease() {
        let SeqValue::Voltage { ease, .. } = glided_trans_note() else {
            panic!("expected a note");
        };
        assert_eq!(
            ease,
            GlideEase {
                curve: GlideCurve::Expo,
                mode: GlideMode::Out,
            }
        );
    }

    /// `$("c4").trans("7").fast("2 4").trans("-5")`.
    fn trans_fast_trans() -> SeqPatternParam {
        SeqPatternParam::from_source(trans_src(
            SeqPatternSource::Fast(fast_payload(
                "2 4",
                trans_src(single_source("c4"), parsed("7"), SpAlignmentMode::In),
            )),
            parsed("-5"),
            SpAlignmentMode::In,
        ))
        .unwrap()
    }

    #[test]
    fn test_trans_on_non_scale_pattern_adds_up_through_fast() {
        assert_eq!(onset_semitones(&trans_fast_trans(), 0), [2.0, 2.0, 2.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_orders_sources_by_chain() {
        let param = trans_fast_trans();
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, ["c4", "7", "2 4", "-5"]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_highlights_every_source_per_note() {
        let mut param = trans_fast_trans();
        param.bake(0.0, 1.0);
        for storage in param.cached_haps().iter() {
            for hap in &storage.haps {
                let spans = &storage.span_arena
                    [hap.span_offset as usize..(hap.span_offset + hap.span_len) as usize];
                let mut idxs: Vec<u32> = spans.iter().map(|s| s.pattern_idx).collect();
                idxs.sort_unstable();
                idxs.dedup();
                assert_eq!(idxs, [0, 1, 2, 3], "every note reads all four sources");
            }
        }
    }

    /// `$arrange([1, $("c4")], [1, $("0 2").scale("c(maj)")]).trans("7")`.
    fn mixed_arrangement_trans() -> SeqPatternParam {
        let arrangement = SeqPatternSource::Arrange(arrange_payload(vec![
            section(1.0, single_source("c4")),
            section(1.0, scale_source("0 2", "c(maj)")),
        ]));
        SeqPatternParam::from_source(trans_src(arrangement, parsed("7"), SpAlignmentMode::In))
            .unwrap()
    }

    #[test]
    fn test_trans_over_mixed_arrangement_shifts_the_plain_section_by_semitones() {
        assert_eq!(onset_semitones(&mixed_arrangement_trans(), 0), [7.0]);
    }

    #[test]
    fn test_trans_over_mixed_arrangement_shifts_the_scale_section_by_semitones() {
        // C4 and E4, the scale's degrees 0 and 2, shifted by 7 semitones, not 7 degrees.
        assert_eq!(onset_semitones(&mixed_arrangement_trans(), 1), [7.0, 11.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_fractional_offsets() {
        let err = plain_trans_error("1.5");
        assert!(err.contains("integer semitone"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_out_of_range_offsets() {
        let err = plain_trans_error("3000000000");
        assert!(err.contains("out of range"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_note_names() {
        let err = plain_trans_error("e4");
        assert!(err.contains("note names"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_chords() {
        let err = plain_trans_error("c4:M7");
        assert!(err.contains("note names"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_scales() {
        let err = plain_trans_error("c4(maj)");
        assert!(err.contains("note names"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_hz_atoms() {
        let err = plain_trans_error("440hz");
        assert!(err.contains("Hz atoms"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_a_missing_space_before_a_sign() {
        let err = plain_trans_error("1+");
        assert!(err.contains("space before"), "{err}");
    }

    #[test]
    fn test_trans_on_non_scale_pattern_reads_x_as_no_shift() {
        let param = plain_trans("c4 e4", "x", SpAlignmentMode::In);
        assert_eq!(onset_semitones(&param, 0), [0.0, 4.0]);
    }

    #[test]
    fn test_trans_on_non_scale_pattern_rejects_an_empty_rhs() {
        let err = plain_trans_error("");
        assert!(err.contains("empty pattern source"), "{err}");
    }

    #[test]
    fn test_scale_over_trans_rejects_note_names_inside() {
        // `.scale(...)` outside `.trans(...)` puts the whole inner tree in the
        // scale-degree domain.
        let err = SeqPatternParam::from_source(scale_src(
            trans_src(single_source("c4"), parsed("1"), SpAlignmentMode::In),
            "c(maj)".to_string(),
        ))
        .unwrap_err();
        assert!(err.contains("note names"), "{err}");
    }

    #[test]
    fn test_glide_survives_trans() {
        let glided = SeqPatternSource::Glide(GlidePatternPayload {
            kind: GlideKindTag::GlidePattern,
            pattern: Box::new(scale_src(single_source("0"), "c(maj)".to_string())),
            length: FactorPayload::Const(0.25),
            curve: GlideCurve::default(),
            mode: GlideMode::default(),
        });
        let param =
            SeqPatternParam::from_source(trans_src(glided, parsed("1"), SpAlignmentMode::In))
                .unwrap();
        let haps = param
            .pattern()
            .unwrap()
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        match haps[0].value {
            SeqValue::Voltage { volts, glide, .. } => {
                assert!((volts - 2.0 / 12.0).abs() < 1e-9, "volts={volts}");
                assert!((glide - 0.25).abs() < 1e-9, "glide={glide}");
            }
            SeqValue::Rest => panic!("expected a note"),
        }
    }

    #[test]
    fn test_trans_after_fast_highlights_its_own_source() {
        // `$("0").scale(...).trans("1").fast("2 4").trans("2")`: sources are
        // the degrees, the first rhs, the factor, then the last rhs.
        let source = trans_src(
            SeqPatternSource::Fast(fast_payload(
                "2 4",
                trans_src(
                    scale_src(single_source("0"), "c(maj)".to_string()),
                    parsed("1"),
                    SpAlignmentMode::In,
                ),
            )),
            parsed("2"),
            SpAlignmentMode::In,
        );
        let mut param = SeqPatternParam::from_source(source).unwrap();
        assert!(param.is_multi_source());
        let sources: Vec<&str> = param
            .per_source()
            .iter()
            .map(|m| m.source.as_str())
            .collect();
        assert_eq!(sources, ["0", "1", "2 4", "2"]);
        param.bake(0.0, 1.0);
        for storage in param.cached_haps().iter() {
            for hap in &storage.haps {
                let spans = &storage.span_arena
                    [hap.span_offset as usize..(hap.span_offset + hap.span_len) as usize];
                let mut idxs: Vec<u32> = spans.iter().map(|s| s.pattern_idx).collect();
                idxs.sort_unstable();
                idxs.dedup();
                assert_eq!(idxs, [0, 1, 2, 3], "every note reads all four sources");
            }
        }
    }

    #[test]
    fn test_note_to_midi_helper() {
        // C4 = MIDI 60
        assert_eq!(note_to_midi('c', None, Some(4)), Some(60));
        // C (default octave 4) = MIDI 60
        assert_eq!(note_to_midi('c', None, None), Some(60));
        // C#4 = MIDI 61
        assert_eq!(note_to_midi('c', Some('#'), Some(4)), Some(61));
        // A0 = MIDI 21
        assert_eq!(note_to_midi('a', None, Some(0)), Some(21));
        // A1 = MIDI 33
        assert_eq!(note_to_midi('a', None, Some(1)), Some(33));
    }

    #[test]
    fn test_from_atom() {
        // Bare numbers are voltages directly (1V/oct).
        let n = SeqValue::from_atom(&AtomValue::Number(2.0)).unwrap();
        assert!(matches!(n, SeqValue::Voltage { volts: v, .. } if (v - 2.0).abs() < 0.001));

        // Note is converted to voltage at parse time
        let note = SeqValue::from_atom(&AtomValue::Note {
            letter: 'a',
            accidental: None,
            octave: Some(4),
        })
        .unwrap();
        // A4 sits 9 semitones above C4 (0 V).
        assert!(matches!(note, SeqValue::Voltage { volts: v, .. } if (v - 0.75).abs() < 0.001));
    }

    #[test]
    fn test_note_octaves_different() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::parse;

        let pattern: modular_pattern::Pattern<SeqValue> =
            parse("a1 a2 a3 a4").expect("Should parse");
        let haps = pattern.query_arc(Fraction::from(0), Fraction::from(1));
        let voltages: Vec<f64> = haps.iter().filter_map(|h| h.value.to_voltage()).collect();

        // One volt per octave, with C4 at 0 V.
        let expected = [-2.25, -1.25, -0.25, 0.75];
        assert_eq!(voltages.len(), expected.len(), "{voltages:?}");
        for (actual, expected) in voltages.iter().zip(expected) {
            assert!((actual - expected).abs() < 1e-9, "{voltages:?}");
        }
    }

    #[test]
    fn single_source_euclidean_highlights_operand_spans() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::{collect_leaf_spans, parse_ast};

        // The single-source `$()` path strips modifier spans so euclidean
        // operand spans (the pulses/steps inside the parens)
        // report at pattern_idx 0. Otherwise `Seq::get_state`'s
        // `idx < num_sources` filter drops every span at pattern_idx >= 1 for a
        // single-source pattern, and the operands never highlight.
        //
        // `0(3,8)`: base atom `0` at span 0..1, pulses `3` at 2..3, steps `8`
        // at 4..5.
        let ast = parse_ast("0(3,8)").expect("parse euclidean");
        let all_spans = collect_leaf_spans(&ast);
        let payload = ParsedPatternPayload {
            ast,
            source: "0(3,8)".to_string(),
            all_spans,
        };
        let param =
            SeqPatternParam::from_source(SeqPatternSource::Single(payload)).expect("from_payload");
        let pattern = param.pattern.as_ref().expect("pattern");
        let haps = pattern.query_arc(Fraction::from(0), Fraction::from(1));
        let ctx = &haps[0].context;

        // Every source span (base + operands) must live at pattern_idx 0:
        // in source_span / source_extra_spans, with nothing left in
        // modifier_spans (which the highlight filter discards).
        assert!(
            ctx.modifier_spans.is_empty(),
            "operand spans must not sit at pattern_idx >= 1: {:?}",
            ctx.modifier_spans
        );
        let idx0: Vec<(usize, usize)> = ctx
            .source_span
            .iter()
            .chain(ctx.source_extra_spans.iter())
            .map(|s| (s.start, s.end))
            .collect();
        assert!(
            idx0.contains(&(2, 3)),
            "pulses operand span missing from pattern_idx 0: {idx0:?}"
        );
        assert!(
            idx0.contains(&(4, 5)),
            "steps operand span missing from pattern_idx 0: {idx0:?}"
        );
    }

    #[test]
    fn test_seq_value_rest_in_pattern() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::parse;

        // SeqValue should allow rest (~) in patterns
        let pattern: modular_pattern::Pattern<SeqValue> =
            parse("c4 ~ e4").expect("Should parse with rest");

        let haps = pattern.query_arc(Fraction::from(0), Fraction::from(1));
        assert_eq!(haps.len(), 3, "Should have 3 haps including rest");

        // Second hap should be a rest
        assert!(haps[1].value.is_rest(), "Second hap should be a rest");
    }

    #[test]
    fn test_seq_value_degrade_in_pattern() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::parse;

        // SeqValue should allow degrade (?) in patterns
        let pattern: modular_pattern::Pattern<SeqValue> =
            parse("c4?").expect("Should parse with degrade");

        // Query multiple times - should always get a hap (either note or rest)
        for i in 0..10 {
            let haps = pattern.query_arc(Fraction::from(i), Fraction::from(i + 1));
            assert_eq!(
                haps.len(),
                1,
                "Should always have exactly 1 hap at cycle {}",
                i
            );
        }
    }

    #[test]
    fn test_seq_value_euclidean_in_pattern() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::parse;

        // SeqValue should allow euclidean in patterns
        let pattern: modular_pattern::Pattern<SeqValue> =
            parse("c4(3,8)").expect("Should parse with euclidean");

        let haps = pattern.query_arc(Fraction::from(0), Fraction::from(1));

        // Should have 8 haps (3 notes + 5 rests)
        assert_eq!(haps.len(), 8, "Should have 8 haps (euclidean 3,8)");

        // Count pulses (non-rests)
        let pulse_count = haps.iter().filter(|h| !h.value.is_rest()).count();
        assert_eq!(pulse_count, 3, "Should have 3 pulses");
    }

    #[test]
    fn replicate_in_sequence_expands_to_siblings() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::parse;

        // Strudel semantics: `!n` inside a sequence replicates the element into
        // `n` sibling steps that share the parent's stepping, NOT one step
        // crammed with a fastcat. So `[c5@1.5 c5!2]` == `[c5@1.5 c5 c5]`
        // (total weight 3.5): c5 at [0,3/7), [3/7,5/7), [5/7,1).
        let pat: modular_pattern::Pattern<SeqValue> = parse("[c5@1.5 c5!2]").expect("should parse");
        let haps = pat.query_arc(Fraction::from(0), Fraction::from_integer(1));
        let spans: Vec<(String, String)> = haps
            .iter()
            .map(|h| (h.part.begin.to_string(), h.part.end.to_string()))
            .collect();
        assert_eq!(
            spans,
            vec![
                ("0".to_string(), "3/7".to_string()),
                ("3/7".to_string(), "5/7".to_string()),
                ("5/7".to_string(), "1".to_string()),
            ],
            "[c5@1.5 c5!2] should split 1.5:1:1 (total 3.5)"
        );

        // Unweighted: `[0 1!2 2]` == `[0 1 1 2]` — four equal quarter steps.
        let pat2: modular_pattern::Pattern<SeqValue> = parse("[0 1!2 2]").expect("should parse");
        let haps2 = pat2.query_arc(Fraction::from(0), Fraction::from_integer(1));
        assert_eq!(haps2.len(), 4, "[0 1!2 2] should produce four steps");
        assert!(
            haps2
                .iter()
                .all(|h| h.part.duration() == Fraction::new(1, 4)),
            "all four steps should be 1/4 wide"
        );
    }

    #[test]
    fn nested_slowcat_fastcat_matches_strudel() {
        use modular_pattern::Fraction;
        use modular_pattern::mini::parse;

        fn note_name(v: f64) -> String {
            let midi = (v * 12.0 + 60.0).round() as i64;
            let names = [
                "c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b",
            ];
            format!("{}{}", names[midi.rem_euclid(12) as usize], midi / 12 - 1)
        }

        // Captured verbatim from Strudel (`@strudel/mini`) for this exact
        // source over [0, 5/2) — one full period. `~` produces silence in
        // Strudel, so rests are absent here (the local engine emits explicit
        // gate-low Rest haps, filtered out below before comparing).
        let src = "<\n  [c5, e, c]@1.5\n  [c5, e, c]!2\n  [c5, f, c#]!2\n  [c5, g, d#]\n  [\n    [c5@1.5 c5!2],\n    [g!2  a#@1.5],\n    [d#@2 ~@1.5]\n  ]@3.5\n  >*4";
        let expected: &[(&str, &str, &str)] = &[
            ("0", "3/8", "c5"),
            ("0", "3/8", "e4"),
            ("0", "3/8", "c4"),
            ("3/8", "5/8", "c5"),
            ("3/8", "5/8", "e4"),
            ("3/8", "5/8", "c4"),
            ("5/8", "7/8", "c5"),
            ("5/8", "7/8", "e4"),
            ("5/8", "7/8", "c4"),
            ("7/8", "9/8", "c5"),
            ("7/8", "9/8", "f4"),
            ("7/8", "9/8", "c#4"),
            ("9/8", "11/8", "c5"),
            ("9/8", "11/8", "f4"),
            ("9/8", "11/8", "c#4"),
            ("11/8", "13/8", "c5"),
            ("11/8", "13/8", "g4"),
            ("11/8", "13/8", "d#4"),
            ("13/8", "15/8", "g4"),
            ("13/8", "2", "c5"),
            ("13/8", "17/8", "d#4"),
            ("15/8", "17/8", "g4"),
            ("2", "9/4", "c5"),
            ("17/8", "5/2", "a#4"),
            ("9/4", "5/2", "c5"),
        ];

        // Compare onset haps by their `whole` span. The engine is consumed
        // one cycle at a time (`query_cycle_all_into`), so a hap whose `whole`
        // crosses an integer boundary is returned as `part` fragments with a
        // shared `whole`; only the onset fragment carries the note. Strudel's
        // one-shot arc query returns those same notes unsplit — matching the
        // onset `whole`s here.
        let pattern: modular_pattern::Pattern<SeqValue> = parse(src).expect("should parse");
        let mut actual: Vec<(String, String, String)> = pattern
            .query_arc(Fraction::from(0), Fraction::new(5, 2))
            .into_iter()
            .filter(|h| h.has_onset() && !h.value.is_rest())
            .map(|h| {
                let whole = h.whole.as_ref().unwrap();
                let v = h.value.to_voltage().unwrap();
                (whole.begin.to_string(), whole.end.to_string(), note_name(v))
            })
            .collect();
        actual.sort();

        let mut expected_sorted: Vec<(String, String, String)> = expected
            .iter()
            .map(|(b, e, n)| (b.to_string(), e.to_string(), n.to_string()))
            .collect();
        expected_sorted.sort();

        assert_eq!(actual, expected_sorted);
    }

    #[test]
    fn chord_and_scale_atoms_play_their_notes_together() {
        use modular_pattern::mini::{convert, test_parser::parse};

        let pat: Pattern<SeqValue> = convert(&parse("c3:M7^1 d").unwrap()).unwrap();
        let haps = pat.query_arc(Fraction::from_integer(0), Fraction::new(1, 2));
        let mut volts: Vec<f64> = haps.iter().filter_map(|h| h.value.to_voltage()).collect();
        volts.sort_by(f64::total_cmp);
        let expected = [4.0, 7.0, 11.0, 12.0].map(|semitones| semitones / 12.0 - 1.0);
        assert_eq!(volts, expected);

        let flat_root: Pattern<SeqValue> = convert(&parse("cb3:M").unwrap()).unwrap();
        let lowest = flat_root
            .query_arc(Fraction::from_integer(0), Fraction::from_integer(1))
            .iter()
            .filter_map(|h| h.value.to_voltage())
            .fold(f64::INFINITY, f64::min);
        assert_eq!(lowest, -13.0 / 12.0, "Cb3 is B2, as the note cb3 is");

        let scale: Pattern<SeqValue> = convert(&parse("c3(0 3 7)").unwrap()).unwrap();
        let haps = scale.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        let mut volts: Vec<f64> = haps.iter().filter_map(|h| h.value.to_voltage()).collect();
        volts.sort_by(f64::total_cmp);
        assert_eq!(
            volts,
            [0.0, 3.0, 7.0].map(|semitones| semitones / 12.0 - 1.0)
        );

        let structure: Pattern<bool> = convert(&parse("c:M7").unwrap()).unwrap();
        let onsets = structure.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        assert_eq!(onsets.len(), 1, "a chord is one onset in a struct pattern");
    }

    #[test]
    fn test_euclidean_with_patterned_pulses() {
        use modular_pattern::mini::{convert, test_parser::parse};

        let ast = parse("c([2 3], 8)").unwrap();
        let pat: Pattern<SeqValue> = convert(&ast).unwrap();

        let haps0 = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        let hits0 = haps0.iter().filter(|h| !h.value.is_rest()).count();

        let haps1 = pat.query_arc(Fraction::from_integer(1), Fraction::from_integer(2));
        let hits1 = haps1.iter().filter(|h| !h.value.is_rest()).count();

        assert!(
            hits0 + hits1 > 0,
            "Patterned euclidean should produce some hits"
        );
        assert_eq!(haps0.len(), 8, "Should have 8 events per cycle");
        assert_eq!(haps1.len(), 8, "Should have 8 events per cycle");
    }

    #[test]
    fn test_euclidean_with_patterned_steps() {
        use modular_pattern::mini::{convert, test_parser::parse};

        let ast = parse("c(3, <4 8>)").unwrap();
        let pat: Pattern<SeqValue> = convert(&ast).unwrap();

        let haps0 = pat.query_arc(Fraction::from_integer(0), Fraction::from_integer(1));
        let haps1 = pat.query_arc(Fraction::from_integer(1), Fraction::from_integer(2));

        assert_eq!(haps0.len(), 4, "Cycle 0: 3-in-4 should have 4 events");
        assert_eq!(haps1.len(), 8, "Cycle 1: 3-in-8 should have 8 events");

        let hits0 = haps0.iter().filter(|h| !h.value.is_rest()).count();
        let hits1 = haps1.iter().filter(|h| !h.value.is_rest()).count();
        assert_eq!(hits0, 3, "3-in-4 should have 3 hits");
        assert_eq!(hits1, 3, "3-in-8 should have 3 hits");
    }
}
