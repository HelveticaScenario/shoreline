//! The keyframe list of `$keyframes`: its entry forms, and the positions of
//! keyframes written without one.

use deserr::{DeserializeError, Deserr, ErrorKind, IntoValue, Sequence, ValuePointerRef};
use schemars::JsonSchema;

use super::curve::{KeyframeCurve, StepCurve};
use crate::poly::PolySignal;

/// One keyframe. `curve` shapes the segment that starts here.
#[derive(Clone, Connect)]
pub struct Keyframe {
    pub value: PolySignal,
    pub position: Option<f32>,
    pub curve: Option<KeyframeCurve>,
}

/// The keyframes in order, with every keyframe's position resolved.
#[derive(Clone, Default, Connect)]
pub struct KeyframeList {
    pub frames: Vec<Keyframe>,
    /// Ascending, one per frame.
    pub positions: Vec<f32>,
}

/// Positions for keyframes written without one, like gradient stops: an
/// untimed first keyframe sits at 0 and an untimed last at 1, and each run of
/// untimed keyframes spreads evenly between its timed neighbours.
pub fn resolve_positions(times: &[Option<f32>]) -> Vec<f32> {
    let n = times.len();
    if n == 1 {
        return vec![times[0].unwrap_or(0.0)];
    }
    let mut out: Vec<Option<f32>> = times.to_vec();
    if let Some(first) = out.first_mut() {
        first.get_or_insert(0.0);
    }
    if let Some(last) = out.last_mut() {
        last.get_or_insert(1.0);
    }
    let mut prev = 0;
    for i in 1..n {
        let Some(end) = out[i] else {
            continue;
        };
        let start = out[prev].unwrap_or(0.0);
        let span = (i - prev) as f32;
        for (k, slot) in out.iter_mut().enumerate().take(i).skip(prev + 1) {
            *slot = Some(start + (end - start) * (k - prev) as f32 / span);
        }
        prev = i;
    }
    out.into_iter().map(|p| p.unwrap_or(0.0)).collect()
}

pub(super) fn unexpected<V: IntoValue, E: DeserializeError>(
    msg: String,
    location: ValuePointerRef<'_>,
) -> E {
    deserr::take_cf_content(E::error::<V>(None, ErrorKind::Unexpected { msg }, location))
}

/// Any array entry is a tuple: `[value]`, `[value, position]`,
/// `[value, position, curve]`, `[value, null, curve]` or `[value, 'step']`.
/// Anything else is a bare value with no position and the default curve.
impl<E: DeserializeError> Deserr<E> for Keyframe {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> Result<Self, E> {
        let deserr::Value::Sequence(seq) = value else {
            return Ok(Keyframe {
                value: PolySignal::deserialize_from_value(value, location)?,
                position: None,
                curve: None,
            });
        };
        let items: Vec<deserr::Value<V>> = seq.into_iter().map(IntoValue::into_value).collect();
        let len = items.len();
        if !(1..=3).contains(&len) {
            return Err(unexpected::<V, E>(
                format!(
                    "a keyframe is a value or [value, position, curve], not an array of {len}; wrap a value for each lane in its own array, like [[0, 3], 0.5]"
                ),
                location,
            ));
        }
        let mut items = items.into_iter();
        let value = PolySignal::deserialize_from_value(
            items.next().expect("length checked"),
            location.push_index(0),
        )?;
        let mut position = None;
        let mut curve = None;
        if let Some(second) = items.next() {
            let at = location.push_index(1);
            match second {
                deserr::Value::Null => {}
                deserr::Value::String(ref s) if len == 2 && s == "step" => {
                    curve = Some(KeyframeCurve::Step);
                }
                deserr::Value::String(_) => {
                    return Err(unexpected::<V, E>(
                        "a keyframe's position is a number, or null to space it evenly; a curve after a value with no position is 'step', or write [value, null, curve]".into(),
                        at,
                    ));
                }
                other => position = Some(f32::deserialize_from_value(other, at)?),
            }
        }
        if let Some(third) = items.next() {
            curve = Some(KeyframeCurve::deserialize_from_value(
                third,
                location.push_index(2),
            )?);
        }
        Ok(Keyframe {
            value,
            position,
            curve,
        })
    }
}

impl<E: DeserializeError> Deserr<E> for KeyframeList {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> Result<Self, E> {
        let frames = <Vec<Keyframe> as Deserr<E>>::deserialize_from_value(value, location)?;
        let times: Vec<Option<f32>> = frames.iter().map(|f| f.position).collect();
        let positions = resolve_positions(&times);
        if let Some(i) = positions.windows(2).position(|w| w[1] < w[0]) {
            return Err(unexpected::<V, E>(
                format!(
                    "keyframe positions must ascend: keyframe {} at {} comes after {}",
                    i + 1,
                    positions[i + 1],
                    positions[i]
                ),
                location.push_index(i + 1),
            ));
        }
        Ok(KeyframeList { frames, positions })
    }
}

impl JsonSchema for KeyframeList {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        std::borrow::Cow::Borrowed("KeyframeList")
    }

    fn json_schema(r#gen: &mut schemars::SchemaGenerator) -> schemars::Schema {
        #[derive(JsonSchema)]
        #[serde(untagged)]
        #[allow(dead_code)]
        enum KeyframeSchema {
            Untimed((PolySignal,)),
            Timed((PolySignal, f32)),
            Curved((PolySignal, f32, KeyframeCurve)),
            SpacedCurved((PolySignal, (), KeyframeCurve)),
            SpacedStep((PolySignal, StepCurve)),
            // A bare value is never an array: an array is a tuple.
            Bare(crate::types::Signal),
        }
        <Vec<KeyframeSchema>>::json_schema(r#gen)
    }
}

#[cfg(test)]
mod tests {
    use super::resolve_positions;

    #[test]
    fn untimed_keyframes_spread_evenly() {
        assert_eq!(
            resolve_positions(&[None, None, None, None]),
            [0.0, 1.0 / 3.0, 2.0 / 3.0, 1.0]
        );
        assert_eq!(
            resolve_positions(&[None, Some(0.5), None, None]),
            [0.0, 0.5, 0.75, 1.0]
        );
        assert_eq!(
            resolve_positions(&[Some(0.2), None, Some(0.4)]),
            [0.2, 0.3, 0.4]
        );
        assert_eq!(resolve_positions(&[None]), [0.0]);
        assert_eq!(resolve_positions(&[Some(0.7)]), [0.7]);
        assert!(resolve_positions(&[]).is_empty());
    }
}
