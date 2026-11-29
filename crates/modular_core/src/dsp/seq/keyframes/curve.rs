//! The curve a `$keyframes` segment takes to the next keyframe: a quadratic
//! or cubic bezier, a bend that is a symmetric quadratic, or a hold.
//!
//! Control points are in 0..5 units across the segment: x spans its time and
//! y its rise, so `[0, 0, 5, 5]` is straight. y may reach past the keyframes
//! to overshoot.

use deserr::{DeserializeError, Deserr, IntoValue, Sequence, ValuePointerRef};
use schemars::JsonSchema;

use super::params::unexpected;
use crate::poly::PolySignal;

/// How a segment moves from its keyframe to the next.
#[derive(Clone, Connect)]
#[expect(
    clippy::large_enum_variant,
    reason = "one curve per keyframe, built on the main thread; boxing the cubic saves little"
)]
pub enum KeyframeCurve {
    /// −5..5: a quadratic whose control point slides along the diagonal, so
    /// 0 is straight, positive starts slowly and negative starts fast.
    Bend(PolySignal),
    /// One control point `(x, y)`.
    Quadratic(PolySignal, PolySignal),
    /// Control points `(x1, y1)` and `(x2, y2)`.
    Cubic(PolySignal, PolySignal, PolySignal, PolySignal),
    /// Holds the keyframe's value until the next.
    Step,
}

/// Bends past this many volts bend no further.
const MAX_BEND: f32 = 5.0;
/// A control point's coordinates are in 0..`SPAN` units.
const SPAN: f32 = 5.0;
/// How far past the keyframes a control point's y may reach, in units.
const OVERSHOOT: f32 = 5.0;
/// Newton steps, guarded by bisection, that find a cubic's time.
const CUBIC_SOLVE_STEPS: usize = 12;

fn finite_or_zero(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

/// A control point's x as a fraction of the segment's time.
fn unit_x(x: f32) -> f32 {
    finite_or_zero(x).clamp(0.0, SPAN) / SPAN
}

/// A control point's y as a fraction of the segment's rise.
fn unit_y(y: f32) -> f32 {
    finite_or_zero(y).clamp(-OVERSHOOT, SPAN + OVERSHOOT) / SPAN
}

/// The control point of a bend, in units.
pub fn bend_control(bend: f32) -> (f32, f32) {
    let b = finite_or_zero(bend).clamp(-MAX_BEND, MAX_BEND);
    (SPAN / 2.0 + b / 2.0, SPAN / 2.0 - b / 2.0)
}

/// A quadratic with control point `(x, y)` in units, at time `t` in 0..1.
pub fn quadratic_ease(x: f32, y: f32, t: f32) -> f32 {
    let (x1, y1) = (unit_x(x), unit_y(y));
    // Solve x(s) = 2(1-s)s·x1 + s² = t, rationalized so it holds as the
    // quadratic term vanishes.
    let root = (x1 * x1 + (1.0 - 2.0 * x1) * t).max(0.0).sqrt();
    let denom = x1 + root;
    let s = if denom > 0.0 {
        (t / denom).clamp(0.0, 1.0)
    } else {
        0.0
    };
    2.0 * (1.0 - s) * s * y1 + s * s
}

fn cubic_at(p1: f32, p2: f32, s: f32) -> f32 {
    let u = 1.0 - s;
    3.0 * u * u * s * p1 + 3.0 * u * s * s * p2 + s * s * s
}

fn cubic_slope(p1: f32, p2: f32, s: f32) -> f32 {
    let u = 1.0 - s;
    3.0 * u * u * p1 + 6.0 * u * s * (p2 - p1) + 3.0 * s * s * (1.0 - p2)
}

/// A cubic with control points `(x1, y1)` and `(x2, y2)` in units, at time
/// `t` in 0..1. Its x only rises, so one time maps to one point.
pub fn cubic_ease(x1: f32, y1: f32, x2: f32, y2: f32, t: f32) -> f32 {
    let (ux1, ux2) = (unit_x(x1), unit_x(x2));
    let (mut lo, mut hi, mut s) = (0.0f32, 1.0f32, t);
    for _ in 0..CUBIC_SOLVE_STEPS {
        let err = cubic_at(ux1, ux2, s) - t;
        if err.abs() < 1e-6 {
            break;
        }
        if err > 0.0 {
            hi = s;
        } else {
            lo = s;
        }
        let slope = cubic_slope(ux1, ux2, s);
        let next = s - err / slope;
        s = if slope > 1e-6 && next > lo && next < hi {
            next
        } else {
            0.5 * (lo + hi)
        };
    }
    cubic_at(unit_y(y1), unit_y(y2), s)
}

impl KeyframeCurve {
    /// The curve's progress from 0 to 1 at `t` in 0..1 on `lane`; past the
    /// keyframes when a control point overshoots.
    pub fn ease(&self, lane: usize, t: f32) -> f32 {
        match self {
            KeyframeCurve::Bend(bend) => {
                let (x, y) = bend_control(bend.get_value(lane));
                quadratic_ease(x, y, t)
            }
            KeyframeCurve::Quadratic(x, y) => {
                quadratic_ease(x.get_value(lane), y.get_value(lane), t)
            }
            KeyframeCurve::Cubic(x1, y1, x2, y2) => cubic_ease(
                x1.get_value(lane),
                y1.get_value(lane),
                x2.get_value(lane),
                y2.get_value(lane),
                t,
            ),
            KeyframeCurve::Step => 0.0,
        }
    }

    /// The curve's controls on `lane` as written, for the editor; unused
    /// slots are 0.
    pub fn controls(&self, lane: usize) -> [f32; 4] {
        match self {
            KeyframeCurve::Bend(bend) => [bend.get_value(lane), 0.0, 0.0, 0.0],
            KeyframeCurve::Quadratic(x, y) => [x.get_value(lane), y.get_value(lane), 0.0, 0.0],
            KeyframeCurve::Cubic(x1, y1, x2, y2) => [
                x1.get_value(lane),
                y1.get_value(lane),
                x2.get_value(lane),
                y2.get_value(lane),
            ],
            KeyframeCurve::Step => [0.0; 4],
        }
    }

    pub fn lanes(&self) -> usize {
        match self {
            KeyframeCurve::Bend(bend) => bend.lanes(),
            KeyframeCurve::Quadratic(x, y) => x.lanes().max(y.lanes()),
            KeyframeCurve::Cubic(x1, y1, x2, y2) => {
                x1.lanes().max(y1.lanes()).max(x2.lanes()).max(y2.lanes())
            }
            KeyframeCurve::Step => 0,
        }
    }
}

/// A bare value or `[bend]` bends; `[x, y]` is a quadratic and
/// `[x1, y1, x2, y2]` a cubic; `'step'` holds.
impl<E: DeserializeError> Deserr<E> for KeyframeCurve {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> Result<Self, E> {
        match value {
            deserr::Value::String(ref s) if s == "step" => Ok(KeyframeCurve::Step),
            deserr::Value::Sequence(seq) => {
                let items: Vec<deserr::Value<V>> =
                    seq.into_iter().map(IntoValue::into_value).collect();
                let len = items.len();
                if ![1, 2, 4].contains(&len) {
                    return Err(unexpected::<V, E>(
                        format!(
                            "a curve is a bend, [x, y], [x1, y1, x2, y2] or 'step', not an array of {len}; wrap a bend for each lane in its own array, like [[1, -2]]"
                        ),
                        location,
                    ));
                }
                let mut items = items.into_iter();
                let mut next = |i: usize| {
                    PolySignal::deserialize_from_value(
                        items.next().expect("length checked"),
                        location.push_index(i),
                    )
                };
                Ok(match len {
                    1 => KeyframeCurve::Bend(next(0)?),
                    2 => KeyframeCurve::Quadratic(next(0)?, next(1)?),
                    _ => KeyframeCurve::Cubic(next(0)?, next(1)?, next(2)?, next(3)?),
                })
            }
            other => Ok(KeyframeCurve::Bend(PolySignal::deserialize_from_value(
                other, location,
            )?)),
        }
    }
}

#[derive(JsonSchema)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub(super) enum StepCurve {
    Step,
}

impl JsonSchema for KeyframeCurve {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        std::borrow::Cow::Borrowed("KeyframeCurve")
    }

    fn json_schema(r#gen: &mut schemars::SchemaGenerator) -> schemars::Schema {
        #[derive(JsonSchema)]
        #[serde(untagged)]
        #[allow(dead_code)]
        #[expect(clippy::large_enum_variant, reason = "only describes the schema")]
        enum CurveSchema {
            Lanes((PolySignal,)),
            Quadratic((PolySignal, PolySignal)),
            Cubic((PolySignal, PolySignal, PolySignal, PolySignal)),
            Step(StepCurve),
            // A bare bend is never an array: an array is a tuple.
            Bend(crate::types::Signal),
        }
        CurveSchema::json_schema(r#gen)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn straight_controls_play_straight() {
        for t in [0.0, 0.1, 0.5, 0.9, 1.0] {
            assert!((quadratic_ease(2.5, 2.5, t) - t).abs() < 1e-5);
            assert!((cubic_ease(0.0, 0.0, 5.0, 5.0, t) - t).abs() < 1e-4);
            assert!((cubic_ease(5.0 / 3.0, 5.0 / 3.0, 10.0 / 3.0, 10.0 / 3.0, t) - t).abs() < 1e-4);
        }
    }

    #[test]
    fn a_full_bend_is_the_corner_quadratic() {
        // Control point (5, 0): x = 2s - s², y = s², so halfway along time
        // s = 1 - sqrt(0.5).
        let s = 1.0 - 0.5f32.sqrt();
        let (x, y) = bend_control(5.0);
        assert_eq!((x, y), (5.0, 0.0));
        assert!((quadratic_ease(x, y, 0.5) - s * s).abs() < 1e-5);
        let (x, y) = bend_control(-5.0);
        assert!((quadratic_ease(x, y, 0.5) - (1.0 - s * s)).abs() < 1e-5);
    }

    #[test]
    fn cubic_matches_css_ease_in_out() {
        // CSS ease-in-out, cubic-bezier(0.42, 0, 0.58, 1), is 0.5 halfway
        // and symmetric about it.
        let e = |t| cubic_ease(2.1, 0.0, 2.9, 5.0, t);
        assert!((e(0.5) - 0.5).abs() < 1e-4);
        assert!((e(0.25) + e(0.75) - 1.0).abs() < 1e-4);
        assert!(e(0.1) < 0.1);
    }

    #[test]
    fn y_overshoots_but_x_holds_time_in_order() {
        let peak = (0..=100)
            .map(|i| cubic_ease(1.0, 8.0, 4.0, 8.0, i as f32 / 100.0))
            .fold(f32::MIN, f32::max);
        assert!(peak > 1.0, "overshoots: {peak}");
        // x past 0..5 clamps; a corner cubic still solves.
        let v = cubic_ease(9.0, 0.0, -3.0, 5.0, 0.5);
        assert!(v.is_finite() && (0.0..=1.0).contains(&v));
    }
}
