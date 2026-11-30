//! The curve a `$keyframes` segment takes to the next keyframe: a bend, a
//! quadratic or cubic bezier, or straight. A jump is two keyframes at one
//! position, not a curve.
//!
//! A bezier's handles are a length and an angle, measured with time as a
//! fraction of the segment and volts over `REACH`: length 5 reaches across the
//! whole segment flat, or `REACH` volts straight up or down. A cubic's two
//! handles hang from their keyframes, angle 0 pointing along time toward the
//! other keyframe and 5 straight up. A quadratic's one control point hangs
//! from the middle of the straight line between the keyframes, angle 0
//! pointing straight up, positive leaning later in time, and ±5 straight down.

use deserr::{DeserializeError, Deserr, IntoValue, Sequence, ValuePointerRef};
use schemars::JsonSchema;

use super::params::unexpected;
use modular_runtime::poly::PolySignal;

/// How a segment moves from its keyframe to the next.
#[derive(Clone, Connect)]
#[expect(
    clippy::large_enum_variant,
    reason = "one curve per keyframe, built on the main thread; boxing the cubic saves little"
)]
pub(super) enum KeyframeCurve {
    /// −5..5: a parabola centred in time, so 0 is straight, positive starts
    /// slowly and negative starts fast.
    Bend(PolySignal),
    /// One control point: `(length, angle)` from the middle of the line
    /// between the keyframes.
    Quadratic(PolySignal, PolySignal),
    /// Two handles: `(length, angle)` from each keyframe.
    Cubic(PolySignal, PolySignal, PolySignal, PolySignal),
}

/// Bends past this many volts bend no further.
const MAX_BEND: f32 = 5.0;
/// A handle's length and angle run to this many volts.
const KNOB: f32 = 5.0;
/// Volts a handle at full length reaches straight up or down.
pub(super) const REACH: f32 = 10.0;
/// Newton steps, guarded by bisection, that find a cubic's time.
const CUBIC_SOLVE_STEPS: usize = 12;

fn finite_or_zero(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

/// A handle's length as a fraction of full.
fn reach(length: f32) -> f32 {
    finite_or_zero(length).clamp(0.0, KNOB) / KNOB
}

/// An angle of −5..5 as radians of −`half_turns`·π..`half_turns`·π.
fn radians(angle: f32, half_turns: f32) -> f32 {
    finite_or_zero(angle).clamp(-KNOB, KNOB) / KNOB * half_turns * std::f32::consts::PI
}

/// A control point: its time as a fraction of the segment, and its volts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Control {
    pub time: f32,
    pub volts: f32,
}

/// A cubic handle hanging from the keyframe at `volts`; `back` points it
/// back in time from the segment's end.
pub(super) fn cubic_handle(length: f32, angle: f32, volts: f32, back: bool) -> Control {
    let r = reach(length);
    let a = radians(angle, 0.5);
    let along = (r * a.cos()).clamp(0.0, 1.0);
    Control {
        time: if back { 1.0 - along } else { along },
        volts: volts + REACH * r * a.sin(),
    }
}

/// The quadratic's control point, hanging from the middle of the line
/// between `from` and `to`.
pub(super) fn quadratic_control(length: f32, angle: f32, from: f32, to: f32) -> Control {
    let r = reach(length);
    let a = radians(angle, 1.0);
    Control {
        time: (0.5 + r * a.sin()).clamp(0.0, 1.0),
        volts: (from + to) / 2.0 + REACH * r * a.cos(),
    }
}

/// The bend's control point: halfway along the time, a quarter of the rise
/// further toward the start per 2.5 of bend.
pub(super) fn bend_control(bend: f32, from: f32, to: f32) -> Control {
    let b = finite_or_zero(bend).clamp(-MAX_BEND, MAX_BEND);
    Control {
        time: 0.5,
        volts: from + (to - from) * (0.5 - b / (2.0 * MAX_BEND)),
    }
}

/// A quadratic from `from` through control `c` to `to`, at time `t` in 0..1.
pub(super) fn quadratic_value(c: Control, from: f32, to: f32, t: f32) -> f32 {
    // Solve x(s) = 2(1-s)s·x1 + s² = t, rationalized so it holds as the
    // quadratic term vanishes.
    let x1 = c.time;
    let root = (x1 * x1 + (1.0 - 2.0 * x1) * t).max(0.0).sqrt();
    let denom = x1 + root;
    let s = if denom > 0.0 {
        (t / denom).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let u = 1.0 - s;
    u * u * from + 2.0 * u * s * c.volts + s * s * to
}

fn cubic_at(p0: f32, p1: f32, p2: f32, p3: f32, s: f32) -> f32 {
    let u = 1.0 - s;
    u * u * u * p0 + 3.0 * u * u * s * p1 + 3.0 * u * s * s * p2 + s * s * s * p3
}

fn cubic_slope(p1: f32, p2: f32, s: f32) -> f32 {
    let u = 1.0 - s;
    3.0 * u * u * p1 + 6.0 * u * s * (p2 - p1) + 3.0 * s * s * (1.0 - p2)
}

/// A cubic from `from` through `c1` and `c2` to `to`, at time `t` in 0..1.
/// Its time only rises, so one time maps to one point.
pub(super) fn cubic_value(c1: Control, c2: Control, from: f32, to: f32, t: f32) -> f32 {
    let (x1, x2) = (c1.time, c2.time);
    let (mut lo, mut hi, mut s) = (0.0f32, 1.0f32, t);
    for _ in 0..CUBIC_SOLVE_STEPS {
        let err = cubic_at(0.0, x1, x2, 1.0, s) - t;
        if err.abs() < 1e-6 {
            break;
        }
        if err > 0.0 {
            hi = s;
        } else {
            lo = s;
        }
        let slope = cubic_slope(x1, x2, s);
        let next = s - err / slope;
        s = if slope > 1e-6 && next > lo && next < hi {
            next
        } else {
            0.5 * (lo + hi)
        };
    }
    cubic_at(from, c1.volts, c2.volts, to, s)
}

impl KeyframeCurve {
    /// The value at `t` in 0..1 on `lane` of a segment from `from` to `to`
    /// volts; past them where a handle overshoots.
    pub(super) fn value(&self, lane: usize, t: f32, from: f32, to: f32) -> f32 {
        match self {
            KeyframeCurve::Bend(bend) => {
                quadratic_value(bend_control(bend.get_value(lane), from, to), from, to, t)
            }
            KeyframeCurve::Quadratic(length, angle) => {
                let c = quadratic_control(length.get_value(lane), angle.get_value(lane), from, to);
                quadratic_value(c, from, to, t)
            }
            KeyframeCurve::Cubic(l1, a1, l2, a2) => {
                let c1 = cubic_handle(l1.get_value(lane), a1.get_value(lane), from, false);
                let c2 = cubic_handle(l2.get_value(lane), a2.get_value(lane), to, true);
                cubic_value(c1, c2, from, to, t)
            }
        }
    }

    /// The curve's controls on `lane` as written, for the editor; unused
    /// slots are 0.
    pub(super) fn controls(&self, lane: usize) -> [f32; 4] {
        match self {
            KeyframeCurve::Bend(bend) => [bend.get_value(lane), 0.0, 0.0, 0.0],
            KeyframeCurve::Quadratic(l, a) => [l.get_value(lane), a.get_value(lane), 0.0, 0.0],
            KeyframeCurve::Cubic(l1, a1, l2, a2) => [
                l1.get_value(lane),
                a1.get_value(lane),
                l2.get_value(lane),
                a2.get_value(lane),
            ],
        }
    }

    /// Whether every control is a constant.
    pub(super) fn is_constant(&self) -> bool {
        match self {
            KeyframeCurve::Bend(bend) => bend.is_constant(),
            KeyframeCurve::Quadratic(l, a) => l.is_constant() && a.is_constant(),
            KeyframeCurve::Cubic(l1, a1, l2, a2) => {
                l1.is_constant() && a1.is_constant() && l2.is_constant() && a2.is_constant()
            }
        }
    }

    pub(super) fn lanes(&self) -> usize {
        match self {
            KeyframeCurve::Bend(bend) => bend.lanes(),
            KeyframeCurve::Quadratic(l, a) => l.lanes().max(a.lanes()),
            KeyframeCurve::Cubic(l1, a1, l2, a2) => {
                l1.lanes().max(a1.lanes()).max(l2.lanes()).max(a2.lanes())
            }
        }
    }
}

/// A bare value or `[bend]` bends; `[length, angle]` is a quadratic and
/// `[length1, angle1, length2, angle2]` a cubic.
impl<E: DeserializeError> Deserr<E> for KeyframeCurve {
    fn deserialize_from_value<V: IntoValue>(
        value: deserr::Value<V>,
        location: ValuePointerRef<'_>,
    ) -> Result<Self, E> {
        match value {
            deserr::Value::Sequence(seq) => {
                let items: Vec<deserr::Value<V>> =
                    seq.into_iter().map(IntoValue::into_value).collect();
                let len = items.len();
                if ![1, 2, 4].contains(&len) {
                    return Err(unexpected::<V, E>(
                        format!(
                            "a curve is a bend, [length, angle] or [length1, angle1, length2, angle2], not an array of {len}; wrap a bend for each lane in its own array, like [[1, -2]]"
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
            // A bare bend is never an array: an array is a tuple.
            Bend(modular_runtime::types::Signal),
        }
        CurveSchema::json_schema(r#gen)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-4
    }

    #[test]
    fn a_full_bend_is_a_parabola() {
        for t in [0.2, 0.5, 0.9] {
            let c = bend_control(5.0, 0.0, 1.0);
            assert!(close(quadratic_value(c, 0.0, 1.0, t), t * t));
        }
        let c = bend_control(-5.0, 0.0, 1.0);
        assert!(close(quadratic_value(c, 0.0, 1.0, 0.5), 0.75));
    }

    #[test]
    fn handles_reach_across_the_segment_or_reach_volts_up() {
        let flat = cubic_handle(5.0, 0.0, 1.0, false);
        assert_eq!(
            flat,
            Control {
                time: 1.0,
                volts: 1.0
            }
        );
        let up = cubic_handle(5.0, 5.0, 1.0, false);
        assert!(close(up.time, 0.0) && close(up.volts, 1.0 + REACH));
        let back = cubic_handle(2.5, 0.0, 3.0, true);
        assert!(close(back.time, 0.5) && close(back.volts, 3.0));
        // Past full length or angle, a handle reaches no further.
        assert_eq!(
            cubic_handle(9.0, 9.0, 0.0, false),
            cubic_handle(5.0, 5.0, 0.0, false)
        );
    }

    #[test]
    fn a_quadratic_hangs_from_the_middle_of_the_line() {
        let c = quadratic_control(0.0, 3.0, 0.0, 4.0);
        assert_eq!(
            c,
            Control {
                time: 0.5,
                volts: 2.0
            }
        );
        let up = quadratic_control(5.0, 0.0, 0.0, 4.0);
        assert!(close(up.time, 0.5) && close(up.volts, 2.0 + REACH));
        let down = quadratic_control(5.0, 5.0, 0.0, 4.0);
        assert!(close(down.volts, 2.0 - REACH));
        // A zero-length control point plays straight.
        for t in [0.1, 0.5, 0.9] {
            assert!(close(quadratic_value(c, 0.0, 4.0, t), 4.0 * t));
        }
    }

    #[test]
    fn a_flat_cubic_matches_css_ease_in_out() {
        // CSS ease-in-out, cubic-bezier(0.42, 0, 0.58, 1): both handles flat,
        // 0.42 of the segment long.
        let c1 = cubic_handle(2.1, 0.0, 0.0, false);
        let c2 = cubic_handle(2.1, 0.0, 1.0, true);
        let e = |t| cubic_value(c1, c2, 0.0, 1.0, t);
        assert!(close(e(0.5), 0.5));
        assert!(close(e(0.25) + e(0.75), 1.0));
        assert!(e(0.1) < 0.1);
    }

    #[test]
    fn a_flat_segment_bulges_with_its_handles() {
        let c1 = cubic_handle(5.0, 5.0, 2.0, false);
        let c2 = cubic_handle(5.0, 5.0, 2.0, true);
        let peak = (0..=100)
            .map(|i| cubic_value(c1, c2, 2.0, 2.0, i as f32 / 100.0))
            .fold(f32::MIN, f32::max);
        assert!(close(peak, 2.0 + 0.75 * REACH), "peak {peak}");
    }
}
