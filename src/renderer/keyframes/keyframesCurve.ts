/**
 * A `$keyframes` segment's curve, computed the way the engine computes it,
 * and the conversions the editor's handles need.
 *
 * A bezier's handles are a length and an angle, measured with time as a
 * fraction of the segment and volts over `REACH`: length 5 reaches across
 * the whole segment flat, or `REACH` volts straight up or down. A cubic's
 * handles hang from their keyframes, angle 0 pointing along time toward the
 * other keyframe and 5 straight up. A quadratic's control point hangs from
 * the middle of the line between the keyframes, angle 0 pointing straight
 * up, positive leaning later in time, and ±5 straight down.
 */

/** A segment's curve, its controls read on one lane. */
export type Curve =
    /** −5..5: a parabola centred in time. */
    | { kind: 'bend'; bend: number }
    | { kind: 'quadratic'; length: number; angle: number }
    | { kind: 'cubic'; l1: number; a1: number; l2: number; a2: number };

export const MAX_BEND = 5;
/** A handle's length and angle run to this many. */
export const KNOB = 5;
/** Volts a handle at full length reaches straight up or down. */
export const REACH = 10;
/** Newton steps, guarded by bisection, that find a cubic's time. */
const CUBIC_SOLVE_STEPS = 12;

/** A control point: its time as a fraction of the segment, and its volts. */
export interface Control {
    time: number;
    volts: number;
}

function finiteOrZero(v: number): number {
    return Number.isFinite(v) ? v : 0;
}

export function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

const reach = (length: number) => clamp(finiteOrZero(length), 0, KNOB) / KNOB;

const radians = (angle: number, halfTurns: number) =>
    (clamp(finiteOrZero(angle), -KNOB, KNOB) / KNOB) * halfTurns * Math.PI;

/** A cubic handle hanging from the keyframe at `volts`; `back` points it
 *  back in time from the segment's end. */
export function cubicHandle(
    length: number,
    angle: number,
    volts: number,
    back: boolean,
): Control {
    const r = reach(length);
    const a = radians(angle, 0.5);
    const along = clamp(r * Math.cos(a), 0, 1);
    return {
        time: back ? 1 - along : along,
        volts: volts + REACH * r * Math.sin(a),
    };
}

/** The quadratic's control point, hanging from the middle of the line
 *  between `from` and `to`. */
export function quadraticControl(
    length: number,
    angle: number,
    from: number,
    to: number,
): Control {
    const r = reach(length);
    const a = radians(angle, 1);
    return {
        time: clamp(0.5 + r * Math.sin(a), 0, 1),
        volts: (from + to) / 2 + REACH * r * Math.cos(a),
    };
}

/** The bend's control point: halfway along the time, nearer the start the
 *  more it bends. */
export function bendControl(bend: number, from: number, to: number): Control {
    const b = clamp(finiteOrZero(bend), -MAX_BEND, MAX_BEND);
    return {
        time: 0.5,
        volts: from + (to - from) * (0.5 - b / (2 * MAX_BEND)),
    };
}

export function quadraticValue(
    c: Control,
    from: number,
    to: number,
    t: number,
): number {
    const x1 = c.time;
    const root = Math.sqrt(Math.max(0, x1 * x1 + (1 - 2 * x1) * t));
    const denom = x1 + root;
    const s = denom > 0 ? clamp(t / denom, 0, 1) : 0;
    const u = 1 - s;
    return u * u * from + 2 * u * s * c.volts + s * s * to;
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, s: number) {
    const u = 1 - s;
    return (
        u * u * u * p0 +
        3 * u * u * s * p1 +
        3 * u * s * s * p2 +
        s * s * s * p3
    );
}

function cubicSlope(p1: number, p2: number, s: number): number {
    const u = 1 - s;
    return 3 * u * u * p1 + 6 * u * s * (p2 - p1) + 3 * s * s * (1 - p2);
}

export function cubicValue(
    c1: Control,
    c2: Control,
    from: number,
    to: number,
    t: number,
): number {
    let lo = 0;
    let hi = 1;
    let s = t;
    for (let i = 0; i < CUBIC_SOLVE_STEPS; i++) {
        const err = cubicAt(0, c1.time, c2.time, 1, s) - t;
        if (Math.abs(err) < 1e-6) {
            break;
        }
        if (err > 0) {
            hi = s;
        } else {
            lo = s;
        }
        const slope = cubicSlope(c1.time, c2.time, s);
        const next = s - err / slope;
        s = slope > 1e-6 && next > lo && next < hi ? next : 0.5 * (lo + hi);
    }
    return cubicAt(from, c1.volts, c2.volts, to, s);
}

/** The curve's control points on a segment from `from` to `to` volts. */
export function controlsOf(curve: Curve, from: number, to: number): Control[] {
    switch (curve.kind) {
        case 'bend':
            return [bendControl(curve.bend, from, to)];
        case 'quadratic':
            return [quadraticControl(curve.length, curve.angle, from, to)];
        case 'cubic':
            return [
                cubicHandle(curve.l1, curve.a1, from, false),
                cubicHandle(curve.l2, curve.a2, to, true),
            ];
    }
}

/** The value at `t` in 0..1 of a segment from `from` to `to`. */
export function curveValue(
    curve: Curve,
    from: number,
    to: number,
    t: number,
): number {
    const [c1, c2] = controlsOf(curve, from, to);
    return c2
        ? cubicValue(c1, c2, from, to, t)
        : quadraticValue(c1, from, to, t);
}

/** The cubic handle that puts its end at control `c`, from the keyframe at
 *  `volts`, as near as its reach allows. */
export function handleTo(
    c: Control,
    volts: number,
    back: boolean,
): { length: number; angle: number } {
    const du = Math.max(0, back ? 1 - c.time : c.time);
    const dv = (c.volts - volts) / REACH;
    const r = Math.min(1, Math.hypot(du, dv));
    return {
        angle: (Math.atan2(dv, du) / (Math.PI / 2)) * KNOB,
        length: r * KNOB,
    };
}

/** The quadratic that puts its control point at `c`, as near as its reach
 *  allows. */
export function quadraticTo(c: Control, from: number, to: number): Curve {
    const du = clamp(c.time - 0.5, -0.5, 0.5);
    const dv = (c.volts - (from + to) / 2) / REACH;
    const r = Math.min(1, Math.hypot(du, dv));
    return {
        angle: (Math.atan2(du, dv) / Math.PI) * KNOB,
        kind: 'quadratic',
        length: r * KNOB,
    };
}

/** The bend whose control point sits at `volts`; a flat segment has none. */
export function bendTo(volts: number, from: number, to: number): Curve {
    const rise = to - from;
    const frac = Math.abs(rise) < 1e-6 ? 0.5 : (volts - from) / rise;
    return {
        bend: clamp((0.5 - frac) * 2 * MAX_BEND, -MAX_BEND, MAX_BEND),
        kind: 'bend',
    };
}

/** The cubic whose handles put its control points at `c1` and `c2`. */
export function cubicTo(
    c1: Control,
    c2: Control,
    from: number,
    to: number,
): Curve {
    const h1 = handleTo(c1, from, false);
    const h2 = handleTo(c2, to, true);
    return {
        a1: h1.angle,
        a2: h2.angle,
        kind: 'cubic',
        l1: h1.length,
        l2: h2.length,
    };
}

/** A straight segment as a cubic: both handles a third of the way along the
 *  line, or as far as they reach. */
export function straightCubic(from: number, to: number): Curve {
    return cubicTo(
        { time: 1 / 3, volts: from + (to - from) / 3 },
        { time: 2 / 3, volts: from + ((to - from) * 2) / 3 },
        from,
        to,
    );
}

/** Whether `curve` plays straight whatever its segment. */
export function isStraight(curve: Curve): boolean {
    return curve.kind === 'bend'
        ? curve.bend === 0
        : curve.kind === 'quadratic' && curve.length === 0;
}

/** `curve` as a curve of `kind` on a segment from `from` to `to`, keeping its
 *  shape where `kind` can hold it. */
export function convertCurve(
    curve: Curve,
    kind: Curve['kind'],
    from: number,
    to: number,
): Curve {
    if (kind === curve.kind) {
        return curve;
    }
    const controls = controlsOf(curve, from, to);
    // The quadratic nearest a cubic: the one whose degree elevation lands
    // midway between the cubic's control points.
    const q =
        controls.length === 1
            ? controls[0]
            : {
                  time: (3 * (controls[0].time + controls[1].time) - 1) / 4,
                  volts:
                      (3 * (controls[0].volts + controls[1].volts) -
                          from -
                          to) /
                      4,
              };
    switch (kind) {
        case 'bend':
            return bendTo(q.volts, from, to);
        case 'quadratic':
            return quadraticTo(q, from, to);
        case 'cubic':
            // Degree elevation: control points two thirds of the way from
            // each end to the quadratic's.
            return cubicTo(
                {
                    time: (2 / 3) * q.time,
                    volts: from + (2 / 3) * (q.volts - from),
                },
                {
                    time: 1 + (2 / 3) * (q.time - 1),
                    volts: to + (2 / 3) * (q.volts - to),
                },
                from,
                to,
            );
    }
}
