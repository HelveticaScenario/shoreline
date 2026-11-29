/**
 * The curve `$keyframes` plays, computed the way the engine computes it:
 * the same position spacing and the same curve shapes.
 */

/**
 * A segment's curve, its controls read on one lane. Control points are in
 * 0..5 units across the segment: x spans its time and y its rise.
 */
export type Curve =
    /** −5..5: a quadratic whose control point slides along the diagonal. */
    | { kind: 'bend'; bend: number }
    | { kind: 'quadratic'; x: number; y: number }
    | { kind: 'cubic'; x1: number; y1: number; x2: number; y2: number };

export const MAX_BEND = 5;
/** A control point's coordinates are in 0..`SPAN` units. */
export const SPAN = 5;
/** A segment without a curve of its own, as the cubic the editor shows it as. */
export const STRAIGHT: Curve = {
    kind: 'cubic',
    x1: SPAN / 3,
    x2: (2 * SPAN) / 3,
    y1: SPAN / 3,
    y2: (2 * SPAN) / 3,
};
/** How far past the keyframes a control point's y may reach, in units. */
export const OVERSHOOT = 5;
/** Newton steps, guarded by bisection, that find a cubic's time. */
const CUBIC_SOLVE_STEPS = 12;

function finiteOrZero(v: number): number {
    return Number.isFinite(v) ? v : 0;
}

export function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

export function clampX(x: number): number {
    return clamp(finiteOrZero(x), 0, SPAN);
}

export function clampY(y: number): number {
    return clamp(finiteOrZero(y), -OVERSHOOT, SPAN + OVERSHOOT);
}

/** The control point of a bend, in units: halfway along the time. */
export function bendControl(bend: number): { x: number; y: number } {
    const b = clamp(finiteOrZero(bend), -MAX_BEND, MAX_BEND);
    return { x: SPAN / 2, y: SPAN / 2 - b / 2 };
}

/** Whether `curve` plays straight: control points on the diagonal keep
 *  the value in step with the time. */
export function isStraight(curve: Curve): boolean {
    switch (curve.kind) {
        case 'bend':
            return curve.bend === 0;
        case 'quadratic':
            return curve.x === curve.y;
        case 'cubic':
            return curve.x1 === curve.y1 && curve.x2 === curve.y2;
    }
}

/** A quadratic with control point `(x, y)` in units, at time `t` in 0..1. */
export function quadraticEase(x: number, y: number, t: number): number {
    const x1 = clampX(x) / SPAN;
    const y1 = clampY(y) / SPAN;
    const root = Math.sqrt(Math.max(0, x1 * x1 + (1 - 2 * x1) * t));
    const denom = x1 + root;
    const s = denom > 0 ? clamp(t / denom, 0, 1) : 0;
    return 2 * (1 - s) * s * y1 + s * s;
}

function cubicAt(p1: number, p2: number, s: number): number {
    const u = 1 - s;
    return 3 * u * u * s * p1 + 3 * u * s * s * p2 + s * s * s;
}

function cubicSlope(p1: number, p2: number, s: number): number {
    const u = 1 - s;
    return 3 * u * u * p1 + 6 * u * s * (p2 - p1) + 3 * s * s * (1 - p2);
}

/** A cubic with control points in units, at time `t` in 0..1. */
export function cubicEase(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    t: number,
): number {
    const ux1 = clampX(x1) / SPAN;
    const ux2 = clampX(x2) / SPAN;
    let lo = 0;
    let hi = 1;
    let s = t;
    for (let i = 0; i < CUBIC_SOLVE_STEPS; i++) {
        const err = cubicAt(ux1, ux2, s) - t;
        if (Math.abs(err) < 1e-6) {
            break;
        }
        if (err > 0) {
            hi = s;
        } else {
            lo = s;
        }
        const slope = cubicSlope(ux1, ux2, s);
        const next = s - err / slope;
        s = slope > 1e-6 && next > lo && next < hi ? next : 0.5 * (lo + hi);
    }
    return cubicAt(clampY(y1) / SPAN, clampY(y2) / SPAN, s);
}

/** The curve's progress from 0 to 1 at `t` in 0..1; past it to overshoot. */
export function ease(curve: Curve, t: number): number {
    switch (curve.kind) {
        case 'bend': {
            const { x, y } = bendControl(curve.bend);
            return quadraticEase(x, y, t);
        }
        case 'quadratic':
            return quadraticEase(curve.x, curve.y, t);
        case 'cubic':
            return cubicEase(curve.x1, curve.y1, curve.x2, curve.y2, t);
    }
}

/** A curve's control point as a quadratic's, in units. */
function quadraticControl(curve: Curve): { x: number; y: number } {
    switch (curve.kind) {
        case 'bend':
            return bendControl(curve.bend);
        case 'quadratic':
            return { x: curve.x, y: curve.y };
        case 'cubic':
            // The quadratic nearest the cubic: the one whose degree
            // elevation lands midway between the cubic's control points.
            return {
                x: (3 * (curve.x1 + curve.x2) - SPAN) / 4,
                y: (3 * (curve.y1 + curve.y2) - SPAN) / 4,
            };
    }
}

/** `curve` as a curve of `kind`, keeping its shape where `kind` can hold it. */
export function convertCurve(curve: Curve, kind: Curve['kind']): Curve {
    if (kind === curve.kind) {
        return curve;
    }
    const q = quadraticControl(curve);
    switch (kind) {
        case 'bend':
            return { bend: clamp(SPAN - 2 * q.y, -MAX_BEND, MAX_BEND), kind };
        case 'quadratic':
            return { kind, x: clampX(q.x), y: clampY(q.y) };
        case 'cubic':
            // Degree elevation: the same curve, with control points two
            // thirds of the way from each end to the quadratic's.
            return {
                kind,
                x1: clampX((2 / 3) * q.x),
                x2: clampX(SPAN + (2 / 3) * (q.x - SPAN)),
                y1: clampY((2 / 3) * q.y),
                y2: clampY(SPAN + (2 / 3) * (q.y - SPAN)),
            };
    }
}

/**
 * Positions for keyframes written without one, like gradient stops: an
 * untimed first keyframe sits at 0 and an untimed last at 1, and each run of
 * untimed keyframes spreads evenly between its timed neighbours.
 */
export function resolvePositions(times: (number | null)[]): number[] {
    const n = times.length;
    if (n === 1) {
        return [times[0] ?? 0];
    }
    const out = [...times];
    if (n > 0) {
        out[0] ??= 0;
        out[n - 1] ??= 1;
    }
    let prev = 0;
    for (let i = 1; i < n; i++) {
        const end = out[i];
        if (end === null) {
            continue;
        }
        const start = out[prev] ?? 0;
        for (let k = prev + 1; k < i; k++) {
            out[k] = start + ((end - start) * (k - prev)) / (i - prev);
        }
        prev = i;
    }
    return out.map((p) => p ?? 0);
}

/** One keyframe of one lane, as the curve reads it. */
export interface CurvePoint {
    position: number;
    value: number;
    /** Shapes the segment that starts here. */
    curve: Curve;
}

/** The curve's value at `t`, clamped to 0..1, as the engine plays it. */
export function valueAt(
    points: CurvePoint[],
    t: number,
    wrap: boolean,
): number {
    const n = points.length;
    if (n === 0) {
        return 0;
    }
    const x = Math.min(1, Math.max(0, t));
    const first = points[0];
    const last = points[n - 1];
    if (n === 1) {
        return first.value;
    }
    if (x < first.position || x >= last.position) {
        if (!wrap) {
            return x < first.position ? first.value : last.value;
        }
        // The wrap segment runs from the last keyframe to the first one a
        // loop later.
        const at = x < first.position ? x + 1 : x;
        const span = Math.max(first.position + 1 - last.position, 1.1920929e-7);
        const local = Math.min(1, Math.max(0, (at - last.position) / span));
        return (
            last.value + (first.value - last.value) * ease(last.curve, local)
        );
    }
    let idx = 0;
    while (idx < n - 2 && points[idx + 1].position <= x) {
        idx++;
    }
    const curr = points[idx];
    const next = points[idx + 1];
    const span = Math.max(next.position - curr.position, 1.1920929e-7);
    const local = Math.min(1, Math.max(0, (x - curr.position) / span));
    return curr.value + (next.value - curr.value) * ease(curr.curve, local);
}
