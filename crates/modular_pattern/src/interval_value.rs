//! Scale-degree value type of scale patterns.
//!
//! A pattern under `.scale(scale)` parses its integer atoms as
//! [`IntervalValue`]s; `seq::lower` gives each its scale, adds `.trans`
//! degrees with `sp_combine`, and resolves it to a V/Oct voltage, applying
//! its semitones after the scale.

/// Value type for scale-degree patterns: either a degree or a rest.
#[derive(Clone, Debug)]
pub enum IntervalValue {
    /// Scale degree (negative moves down), raised by `semitones` chromatic
    /// steps once it resolves through the scale.
    Degree {
        degree: i32,
        semitones: i32,
        /// The `'` velocity (0–1), if the note is marked.
        velocity: Option<f32>,
    },
    /// Rest - no output, gate low
    Rest,
}

impl crate::mini::convert::FromMiniAtom for IntervalValue {
    fn from_atom(
        atom: &crate::mini::ast::AtomValue,
    ) -> Result<Self, crate::mini::convert::ConvertError> {
        use crate::mini::ast::AtomValue;
        use crate::mini::convert::ConvertError;
        let (n, semitones) = match atom {
            AtomValue::Number(n) => (*n, 0),
            AtomValue::Altered { value, semitones } => (*value, *semitones),
            AtomValue::Hz(_) => return Err(ConvertError::InvalidAtom(
                "a scale pattern reads its atoms as scale-degree integers, so Hz atoms are not allowed under .scale(...)".into(),
            )),
            AtomValue::Note { .. } | AtomValue::Chord { .. } | AtomValue::Scale { .. } => return Err(ConvertError::InvalidAtom(
                "a scale pattern reads its atoms as scale-degree integers, so note names, chords and scales are not allowed under .scale(...)".into(),
            )),
            AtomValue::Truthy => return Err(ConvertError::InvalidAtom(
                "'x' is a structure marker with no pitch; it is only valid inside .struct() boolean patterns".into(),
            )),
            AtomValue::Word(word) => return Err(crate::mini::convert::kit_atom_err(word)),
            AtomValue::Kit(_) => {
                return Err(ConvertError::InvalidAtom(
                    crate::mini::convert::KIT_HIT_NO_PITCH_ERR.into(),
                ));
            }
        };
        if !n.is_finite() || n.fract() != 0.0 {
            return Err(ConvertError::InvalidAtom(format!(
                "IntervalValue requires integer scale degrees, got {n}"
            )));
        }
        Ok(IntervalValue::Degree {
            degree: n as i32,
            semitones,
            velocity: None,
        })
    }

    fn from_list(
        atoms: &[crate::mini::ast::AtomValue],
    ) -> Result<Self, crate::mini::convert::ConvertError> {
        if atoms.len() == 1 {
            Self::from_atom(&atoms[0])
        } else {
            Err(crate::mini::convert::ConvertError::ListNotSupported)
        }
    }

    fn combine_with_head(
        _head_atoms: &[crate::mini::ast::AtomValue],
        _tail: &Self,
    ) -> Result<Self, crate::mini::convert::ConvertError> {
        Err(crate::mini::convert::ConvertError::ListNotSupported)
    }

    fn rest_value() -> Option<Self> {
        Some(IntervalValue::Rest)
    }

    fn supports_rest() -> bool {
        true
    }

    fn supports_velocity() -> bool {
        true
    }

    fn with_velocity(&self, velocity: f32) -> Self {
        let mut value = self.clone();
        if let IntervalValue::Degree {
            velocity: v @ None, ..
        } = &mut value
        {
            *v = Some(velocity);
        }
        value
    }
}

impl crate::mini::convert::HasRest for IntervalValue {
    fn rest_value() -> Self {
        IntervalValue::Rest
    }
}

/// Error returned when a pattern source string is empty or whitespace-only.
/// A rest (`~`) is a real atom and stays valid.
pub const EMPTY_PATTERN_SOURCE_ERR: &str =
    "empty pattern source: a pattern string must contain at least one atom";
