//! The keyframe list of `$keyframes`: its entry forms, and the positions of
//! keyframes written without one.

use deserr::{DeserializeError, Deserr, ErrorKind, IntoValue, Sequence, ValuePointerRef};
use schemars::JsonSchema;

use super::curve::KeyframeCurve;
use modular_runtime::poly::PolySignal;

/// One keyframe. `curve` shapes the segment that starts here.
#[derive(Clone, Connect)]
pub(super) struct Keyframe {
    pub value: PolySignal,
    pub position: Option<f32>,
    pub curve: Option<KeyframeCurve>,
}

/// The keyframes in order, with every keyframe's position resolved.
#[derive(Clone, Default, Connect)]
pub(super) struct KeyframeList {
    pub frames: Vec<Keyframe>,
    /// Ascending, one per frame.
    pub positions: Vec<f32>,
    /// Some keyframe value or curve control is a cable, so its live value
    /// changes as the patch plays.
    pub cabled: bool,
}

/// Positions for keyframes written without one, like gradient stops: an
/// untimed first keyframe sits at 0 and an untimed last at 1, and each run of
/// untimed keyframes spreads evenly between its timed neighbours.
pub(super) fn resolve_positions(times: &[Option<f32>]) -> Vec<f32> {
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
/// `[value, position, curve]` or `[value, null, curve]`.
/// Anything else is a bare value with no position and no curve, so its
/// segment is straight.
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
                deserr::Value::String(_) => {
                    return Err(unexpected::<V, E>(
                        "a keyframe's position is a number, or null to space it evenly".into(),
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
        // Untimed keyframes between two written positions always fall in
        // order, so only the written positions, and the 0 and 1 an untimed
        // first or last keyframe takes, can be out of order.
        let last = times.len().saturating_sub(1);
        let anchors = times.iter().enumerate().filter_map(|(i, t)| match t {
            Some(p) => Some((i, *p)),
            None if i == 0 => Some((i, 0.0)),
            None if i == last => Some((i, 1.0)),
            None => None,
        });
        let mut prev: Option<(usize, f32)> = None;
        for (i, p) in anchors {
            if let Some((j, q)) = prev
                && p < q
            {
                return Err(unexpected::<V, E>(
                    format!(
                        "keyframe positions must ascend: keyframe {i} at {p} comes after keyframe {j} at {q}{}",
                        if times[i].is_none() {
                            " (an untimed last keyframe sits at 1)"
                        } else {
                            ""
                        }
                    ),
                    location.push_index(i),
                ));
            }
            prev = Some((i, p));
        }
        let positions = resolve_positions(&times);
        let cabled = frames
            .iter()
            .any(|f| !f.value.is_constant() || f.curve.as_ref().is_some_and(|c| !c.is_constant()));
        Ok(KeyframeList {
            frames,
            positions,
            cabled,
        })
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
            // A bare value is never an array: an array is a tuple.
            Bare(modular_runtime::types::Signal),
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
