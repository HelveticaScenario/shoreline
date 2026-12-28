//! Lowering a wire [`SeqPatternSource`] to the runtime `Pattern<SeqValue>`
//! `$cycle` plays, plus the flat per-source metadata its highlights index.
//!
//! A pattern lowers in one of two domains. Pitch patterns lower straight to
//! voltages, where `.trans` shifts each V/Oct pitch by integer semitones
//! (`1/12 V` per semitone). A scale pattern (a `.scale(...)` node, anything
//! built on one, or an arrangement whose every section is one) lowers to
//! [`DegreeValue`]s, each note carrying the scale it resolves through, and
//! turns into voltages only at its root. That is what lets `.trans` add
//! degrees after `.fast` or across an arrangement whose sections use different
//! scales. `.shift` adds volts in either domain, after a degree's scale.
//!
//! Every wrapper (`.fast`, `.struct`, `$arrange`, …) lowers the same way in
//! both domains; [`Domain`] supplies the parts that differ. A method's pattern
//! argument (a `.struct` rhythm, a `.fast` factor, `.shift`'s volts) lowers
//! the same way in a domain of its own, from `super::operand`.

use std::sync::Arc;

use modular_dsp_common::scale::ScaleSpec;
use modular_pattern::sp_combine::combine_sp;
use modular_pattern::{Fraction, Pattern, mini};

use super::glide_curve::GlideEase;
use super::interval_value::{EMPTY_PATTERN_SOURCE_ERR, IntervalValue};
use super::operand::{SemitoneValue, VoltsValue};
use super::seq_value::{
    ArrangePatternPayload, BeatPatternPayload, FactorPayload, FastPatternPayload,
    GlidePatternPayload, KitPatternPayload, ParsedPatternPayload, ScalePatternPayload,
    SeqPatternSource, SeqSourceMeta, SeqValue, ShiftPatternPayload, SlowPatternPayload,
    StructPatternPayload, TransPatternPayload,
};

/// A lowered pattern and the sources its haps' `pattern_idx` index into.
pub(super) type Lowered<V> = Result<(Pattern<V>, Vec<SeqSourceMeta>), String>;

/// Lower any wire pattern to voltages.
pub(crate) fn lower_source(source: SeqPatternSource) -> Lowered<SeqValue> {
    SeqValue::lower(source)
}

/// A note of a scale pattern before it resolves to a voltage.
#[derive(Clone, Debug)]
pub(crate) enum DegreeValue {
    Note {
        degree: i32,
        /// Chromatic steps added after `degree` resolves through the scale.
        semitones: i32,
        /// Volts added to what `degree` and `semitones` resolve to.
        shift: f64,
        /// The scale of the nearest enclosing `.scale(...)`. Every note that
        /// reaches a scale pattern's root has one: `is_scaled` admits only
        /// trees whose every source sits under a `.scale`.
        scale: Option<Arc<ScaleSpec>>,
        glide: f64,
        ease: GlideEase,
        velocity: Option<f32>,
    },
    Rest,
}

impl DegreeValue {
    fn from_interval(value: &IntervalValue) -> Self {
        match value {
            IntervalValue::Degree {
                degree,
                semitones,
                velocity,
            } => DegreeValue::Note {
                degree: *degree,
                semitones: *semitones,
                shift: 0.0,
                scale: None,
                glide: 0.0,
                ease: GlideEase::default(),
                velocity: *velocity,
            },
            IntervalValue::Rest => DegreeValue::Rest,
        }
    }

    fn resolve(&self) -> SeqValue {
        match self {
            DegreeValue::Note {
                degree,
                semitones,
                shift,
                scale: Some(scale),
                glide,
                ease,
                velocity,
            } => SeqValue::Voltage {
                volts: scale.degree_voltage(*degree, *semitones) + shift,
                glide: *glide,
                ease: *ease,
                velocity: *velocity,
                lane: None,
            },
            DegreeValue::Note { scale: None, .. } | DegreeValue::Rest => SeqValue::Rest,
        }
    }
}

/// Whether `source` is a scale pattern, so it lowers to degrees.
fn is_scaled(source: &SeqPatternSource) -> bool {
    match source {
        SeqPatternSource::Scale(_) => true,
        SeqPatternSource::Trans(p) => is_scaled(&p.pattern),
        SeqPatternSource::Shift(p) => is_scaled(&p.pattern),
        SeqPatternSource::Fast(p) => is_scaled(&p.pattern),
        SeqPatternSource::Slow(p) => is_scaled(&p.pattern),
        SeqPatternSource::Struct(p) => is_scaled(&p.pattern),
        SeqPatternSource::Beat(p) => is_scaled(&p.pattern),
        SeqPatternSource::Glide(p) => is_scaled(&p.pattern),
        SeqPatternSource::Kit(_) => false,
        SeqPatternSource::Arrange(p) => p.sections.iter().all(|s| is_scaled(&s.pattern)),
        SeqPatternSource::Single(_) => false,
    }
}

/// The value domain a pattern lowers in. The defaults are those of a domain
/// of plain numbers, where a pitch method has nothing to work on.
pub(super) trait Domain: Clone + Send + Sync + 'static {
    /// Lower a nested pattern, the recursion every wrapper goes through.
    fn lower(source: SeqPatternSource) -> Lowered<Self> {
        lower_in::<Self>(source)
    }
    /// Parse one mini-notation source.
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self>;
    fn scale(_payload: ScalePatternPayload) -> Lowered<Self> {
        Err(not_numbers_err("scale"))
    }
    fn trans(_payload: TransPatternPayload) -> Lowered<Self> {
        Err(not_numbers_err("trans"))
    }
    fn shift(_payload: ShiftPatternPayload) -> Lowered<Self> {
        Err(not_numbers_err("shift"))
    }
    fn glide(_payload: GlidePatternPayload) -> Lowered<Self> {
        Err(not_numbers_err("glide"))
    }
    fn kit(_payload: KitPatternPayload) -> Lowered<Self> {
        Err(not_numbers_err("kit"))
    }
    /// The value of a silent `.struct` step; `None` where values have no
    /// rest, so the step is a gap.
    fn rest() -> Option<Self>;
}

fn not_numbers_err(method: &str) -> String {
    format!("a pattern with .{method} plays notes, and this argument takes a pattern of numbers")
}

impl Domain for SeqValue {
    fn lower(source: SeqPatternSource) -> Lowered<Self> {
        if is_scaled(&source) {
            let (pattern, per_source) = DegreeValue::lower(source)?;
            Ok((pattern.fmap(DegreeValue::resolve), per_source))
        } else {
            lower_in::<SeqValue>(source)
        }
    }

    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        parse_source::<SeqValue>(payload)
    }

    fn scale(_payload: ScalePatternPayload) -> Lowered<Self> {
        unreachable!("a .scale(...) node is scaled, so it lowers in the degree domain")
    }

    /// Shift each V/Oct pitch by `rhs` semitones (`1/12 V` per semitone),
    /// aligned by `mode`. A note keeps its glide and velocity.
    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        lower_trans(payload, |note, step| match step {
            SemitoneValue::Semitones(n) => note.shifted(f64::from(*n) / 12.0),
            SemitoneValue::Rest => SeqValue::Rest,
        })
    }

    fn shift(payload: ShiftPatternPayload) -> Lowered<Self> {
        lower_shift(payload, SeqValue::shifted, SeqValue::Rest)
    }

    fn glide(payload: GlidePatternPayload) -> Lowered<Self> {
        lower_glide(payload, SeqValue::with_glide)
    }

    fn kit(payload: KitPatternPayload) -> Lowered<Self> {
        Self::lower(*payload.pattern)
    }

    fn rest() -> Option<Self> {
        Some(SeqValue::Rest)
    }
}

impl SeqValue {
    /// This note with a glide `glide` cycles long.
    fn with_glide(&self, glide: f64, ease: GlideEase) -> Self {
        match *self {
            SeqValue::Voltage {
                volts,
                velocity,
                lane,
                ..
            } => SeqValue::Voltage {
                volts,
                glide,
                ease,
                velocity,
                lane,
            },
            SeqValue::Rest => SeqValue::Rest,
        }
    }

    /// This note `by` volts higher.
    fn shifted(&self, by: f64) -> Self {
        let mut note = *self;
        if let SeqValue::Voltage { volts, .. } = &mut note {
            *volts += by;
        }
        note
    }
}

impl Domain for DegreeValue {
    fn leaf(payload: ParsedPatternPayload) -> Lowered<Self> {
        let (pattern, per_source) = parse_source::<IntervalValue>(payload)?;
        Ok((pattern.fmap(DegreeValue::from_interval), per_source))
    }

    /// Give every note of the inner pattern this scale, replacing any scale
    /// an inner `.scale(...)` gave it.
    fn scale(payload: ScalePatternPayload) -> Lowered<Self> {
        let scale = ScaleSpec::parse(&payload.scale)
            .map_err(|reason| format!("invalid scale \"{}\": {reason}", payload.scale))?;
        let scale = Arc::new(scale);
        let (inner, per_source) = Self::lower(*payload.pattern)?;
        let scaled = inner.fmap(move |value| {
            let mut value = value.clone();
            if let DegreeValue::Note { scale: s, .. } = &mut value {
                *s = Some(Arc::clone(&scale));
            }
            value
        });
        Ok((scaled, per_source))
    }

    /// Add the `rhs` degrees and semitones to each note, aligned by `mode`. A
    /// note keeps its own scale, glide and velocity.
    fn trans(payload: TransPatternPayload) -> Lowered<Self> {
        lower_trans(payload, |note: &DegreeValue, step| {
            let mut note = note.clone();
            match (&mut note, step) {
                (
                    DegreeValue::Note {
                        degree, semitones, ..
                    },
                    IntervalValue::Degree {
                        degree: step,
                        semitones: shift,
                        ..
                    },
                ) => {
                    *degree += step;
                    *semitones += shift;
                }
                _ => return DegreeValue::Rest,
            }
            note
        })
    }

    fn shift(payload: ShiftPatternPayload) -> Lowered<Self> {
        lower_shift(payload, DegreeValue::shifted, DegreeValue::Rest)
    }

    fn glide(payload: GlidePatternPayload) -> Lowered<Self> {
        lower_glide(payload, DegreeValue::with_glide)
    }

    fn rest() -> Option<Self> {
        Some(DegreeValue::Rest)
    }
}

impl DegreeValue {
    /// This note with a glide `glide` cycles long.
    fn with_glide(&self, glide: f64, ease: GlideEase) -> Self {
        let mut note = self.clone();
        if let DegreeValue::Note {
            glide: g, ease: e, ..
        } = &mut note
        {
            *g = glide;
            *e = ease;
        }
        note
    }

    /// This note `by` volts higher than its degree resolves to.
    fn shifted(&self, by: f64) -> Self {
        let mut note = self.clone();
        if let DegreeValue::Note { shift, .. } = &mut note {
            *shift += by;
        }
        note
    }
}

/// Lower `source` in domain `V`, recursing through `V::lower`.
pub(super) fn lower_in<V: Domain>(source: SeqPatternSource) -> Lowered<V> {
    match source {
        SeqPatternSource::Single(p) => V::leaf(p),
        SeqPatternSource::Scale(p) => V::scale(p),
        SeqPatternSource::Trans(p) => V::trans(p),
        SeqPatternSource::Shift(p) => V::shift(p),
        SeqPatternSource::Fast(p) => lower_fast::<V>(p),
        SeqPatternSource::Slow(p) => lower_slow::<V>(p),
        SeqPatternSource::Struct(p) => lower_struct::<V>(p),
        SeqPatternSource::Beat(p) => lower_beat::<V>(p),
        SeqPatternSource::Glide(p) => V::glide(p),
        SeqPatternSource::Kit(p) => V::kit(p),
        SeqPatternSource::Arrange(p) => lower_arrange::<V>(p),
    }
}

/// Parse one mini-notation source into a pattern of `T` and its one metadata
/// entry. Modifier spans are stripped so euclidean operands and patterned
/// `*`/`/` factors highlight as part of this source, at `pattern_idx` 0.
pub(super) fn parse_source<T>(payload: ParsedPatternPayload) -> Lowered<T>
where
    T: mini::FromMiniAtom + Clone + Send + Sync + 'static,
{
    if payload.source.trim().is_empty() {
        return Err(EMPTY_PATTERN_SOURCE_ERR.to_string());
    }
    let pattern = mini::convert::<T>(&payload.ast)
        .map_err(|e| e.to_string())?
        .strip_modifier_spans();
    let per_source = vec![SeqSourceMeta {
        source: payload.source,
        all_spans: payload.all_spans,
    }];
    Ok((pattern, per_source))
}

/// Lower a method's pattern argument, or an `$arrange` section, in domain `V`.
/// Its sources follow the ones in `per_source`, its highlights shifted to
/// their slots.
fn lower_operand<V: Domain>(
    source: SeqPatternSource,
    per_source: &mut Vec<SeqSourceMeta>,
) -> Result<Pattern<V>, String> {
    let (pattern, metas) = V::lower(source)?;
    let pattern = pattern.offset_pattern_idx(per_source.len() as u32);
    per_source.extend(metas);
    Ok(pattern)
}

/// Lower an `$arrange(...)` payload: lower each section and stitch them in
/// time. Cycle counts are positive integers, or a single trailing `Infinity`.
fn lower_arrange<V: Domain>(payload: ArrangePatternPayload) -> Lowered<V> {
    if payload.sections.is_empty() {
        return Err("$arrange requires at least one section".to_string());
    }
    let section_count = payload.sections.len();
    let mut per_source: Vec<SeqSourceMeta> = Vec::new();
    let mut sections: Vec<(Option<Fraction>, Pattern<V>)> = Vec::with_capacity(section_count);

    for (i, section) in payload.sections.into_iter().enumerate() {
        let cycles = section.cycles.to_finite_cycles()?;
        if cycles.is_none() && i + 1 != section_count {
            return Err(
                "$arrange: an Infinity section must be the last section (sections after it \
                 can never play)"
                    .to_string(),
            );
        }
        sections.push((cycles, lower_operand(section.pattern, &mut per_source)?));
    }

    Ok((modular_pattern::arrange(sections), per_source))
}

/// Lower a `.fast(...)` wrapper. The sources of a pattern factor
/// (`.fast("2 4")`) follow the inner ones, so the active factor lights up as
/// it drives the speed; a constant factor adds no source.
fn lower_fast<V: Domain>(payload: FastPatternPayload) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let factor = lower_factor(payload.factor, &mut per_source)?;
    Ok((inner.fast(factor), per_source))
}

/// Lower a `.slow(...)` wrapper, the time-inverse of [`lower_fast`].
fn lower_slow<V: Domain>(payload: SlowPatternPayload) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let factor = lower_factor(payload.factor, &mut per_source)?;
    Ok((inner.slow(factor), per_source))
}

/// Lower a `.struct(...)` wrapper: impose the boolean pattern's timing on the
/// inner values, once per onset however many of its steps start there. The bool
/// pattern's sources follow the inner ones.
fn lower_struct<V: Domain>(payload: StructPatternPayload) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let bool_pat = lower_operand::<bool>(*payload.bool_pattern, &mut per_source)?.merge_onsets();
    let pattern = match V::rest() {
        Some(rest) => inner.struct_with_rest(&bool_pat, rest),
        None => inner.struct_with_gaps(&bool_pat),
    };
    Ok((pattern, per_source))
}

/// Lower a `.beat(...)` wrapper: place the inner values on the beat grid.
/// Pattern arguments are sources in the TS span order, `t` then `div`.
fn lower_beat<V: Domain>(payload: BeatPatternPayload) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let t = lower_factor(payload.t, &mut per_source)?;
    let div = lower_factor(payload.div, &mut per_source)?;
    Ok((inner.beat_with(t, div), per_source))
}

/// Lower a `.trans(...)` wrapper: `add` each offset, read in domain `O`, to
/// the inner values, lined up by the payload's mode.
pub(super) fn lower_trans<V: Domain, O: Domain>(
    payload: TransPatternPayload,
    add: fn(&V, &O) -> V,
) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let offsets = lower_operand::<O>(*payload.rhs, &mut per_source)?;
    let shifted = combine_sp(&inner, &offsets, payload.mode.to_rt(), add);
    Ok((shifted, per_source))
}

/// Lower a `.shift(...)` wrapper: raise each inner value by the volts lined up
/// with it by the payload's mode, with `shifted`. A rest in the volts makes a
/// value it meets `rest`.
pub(super) fn lower_shift<V: Domain>(
    payload: ShiftPatternPayload,
    shifted: fn(&V, f64) -> V,
    rest: V,
) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let volts = lower_factor::<VoltsValue>(payload.volts, &mut per_source)?;
    let pattern = combine_sp(
        &inner,
        &volts,
        payload.mode.to_rt(),
        move |value, by| match by {
            VoltsValue::Volts(by) => shifted(value, *by),
            VoltsValue::Rest => rest.clone(),
        },
    );
    Ok((pattern, per_source))
}

/// Lower a `.glide(...)` wrapper: give each note the glide length at its
/// onset, or zero where the length pattern is silent. Notes keep their own
/// timing.
fn lower_glide<V: Domain>(
    payload: GlidePatternPayload,
    with_glide: fn(&V, f64, GlideEase) -> V,
) -> Lowered<V> {
    let (inner, mut per_source) = V::lower(*payload.pattern)?;
    let length = lower_factor::<Fraction>(payload.length, &mut per_source)?;
    let ease = GlideEase {
        curve: payload.curve,
        mode: payload.mode,
    };
    let glided = inner.app_onset(&length, move |value: &V, length| {
        with_glide(value, length.map_or(0.0, |l| l.to_f64().max(0.0)), ease)
    });
    Ok((glided, per_source))
}

/// Lower a numeric pattern-method argument (`.fast`/`.slow` factor, `.beat`
/// t/div, `.glide` length, `.shift` volts). A constant has no source; a
/// pattern's join `per_source`.
fn lower_factor<V: Domain + From<f64>>(
    factor: FactorPayload,
    per_source: &mut Vec<SeqSourceMeta>,
) -> Result<Pattern<V>, String> {
    match factor {
        FactorPayload::Const(n) => {
            if !n.is_finite() {
                return Err("pattern method argument must be a finite number".to_string());
            }
            Ok(modular_pattern::pure(V::from(n)))
        }
        FactorPayload::Pattern(source) => lower_operand(*source, per_source),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lower_factor_rejects_non_finite_const() {
        // JSON cannot carry NaN or ∞, so the guard is exercised directly.
        // `Fraction::from(f64)` maps a non-finite value to 0, which would
        // otherwise pass as factor 0 (silence).
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(
                lower_factor::<Fraction>(FactorPayload::Const(bad), &mut Vec::new()).is_err(),
                "non-finite const factor {bad} must be rejected"
            );
        }
    }
}
