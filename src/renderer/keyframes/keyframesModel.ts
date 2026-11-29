/**
 * The panel's view of a `$keyframes` call's params, decoded from the
 * `appliedPatch` params, and the canonical form the panel sends back to the
 * engine. The DSL hands every keyframe over as a tuple: `[value]`,
 * `[value, position]`, `[value, position, curve]`, `[value, null, curve]` or
 * `[value, 'step']`. A curve is a bend, `[bend]` with a bend per lane,
 * a quadratic `[x, y]`, a cubic `[x1, y1, x2, y2]`
 * `[in, out]` or `'step'`.
 */
import { parseSliderValue } from '../../shared/dsl/sliderUnits';
import {
    type Curve,
    type CurvePoint,
    OVERSHOOT,
    SPAN,
    STRAIGHT,
    resolvePositions,
} from './keyframesMath';

export interface RawKeyframesParams {
    keyframes: unknown[];
    ui?: boolean;
    [key: string]: unknown;
}

/** One keyframe's parts, in the panel's terms. */
export interface RawKeyframe {
    /** A constant, note string, cable, or one of those per lane. */
    value: unknown;
    position: number | null;
    /** The curve as written, or null for a straight segment. */
    curve: unknown;
}

/** The engine's view of `$keyframes` volts, which the panel draws. */
export const MIN_VOLTS = -5;
export const MAX_VOLTS = 5;

export function decodeKeyframe(raw: unknown): RawKeyframe {
    if (!Array.isArray(raw)) {
        return { curve: null, position: null, value: raw };
    }
    const [value, second, third] = raw as unknown[];
    if (second === 'step' && raw.length === 2) {
        return { curve: second, position: null, value };
    }
    return {
        curve: third ?? null,
        position: typeof second === 'number' ? second : null,
        value,
    };
}

/** The tuple the panel sends the engine for `kf`. */
export function encodeKeyframe(kf: RawKeyframe): unknown[] {
    return kf.curve === null
        ? [kf.value, kf.position]
        : [kf.value, kf.position, kf.curve];
}

export function decodeKeyframes(params: RawKeyframesParams): RawKeyframe[] {
    return params.keyframes.map(decodeKeyframe);
}

/** How `curve` is written in the params. */
export function encodeCurve(curve: Curve): unknown {
    switch (curve.kind) {
        case 'bend':
            return curve.bend;
        case 'quadratic':
            return [curve.x, curve.y];
        case 'cubic':
            return [curve.x1, curve.y1, curve.x2, curve.y2];
        case 'step':
            return 'step';
    }
}

/** The signals a written curve reads: a bend, or its control points'
 *  coordinates. */
function curveControls(raw: unknown): unknown[] {
    if (raw === 'step') {
        return [];
    }
    if (Array.isArray(raw)) {
        return [1, 2, 4].includes(raw.length) ? raw : [];
    }
    return [raw];
}

/** A curve as one lane plays it. */
export interface CurveView {
    curve: Curve;
    /** A cable or a value per lane: drawn as it plays, never edited. */
    locked: boolean;
}

/**
 * The written curve `raw` (null for straight) on `lane`; controls only the
 * engine knows read from `reported`.
 */
export function viewCurve(
    raw: unknown,
    lane: number,
    reported: number[] | undefined,
): CurveView {
    if (raw === null || raw === undefined) {
        return { curve: STRAIGHT, locked: false };
    }
    if (raw === 'step') {
        return { curve: { kind: 'step' }, locked: false };
    }
    const controls = curveControls(raw);
    let locked = false;
    const values = controls.map((c, i) => {
        locked ||= Array.isArray(c);
        const constant = constantVolts(laneValue(c, lane));
        if (constant !== null) {
            return constant;
        }
        locked = true;
        const live = reported?.[i];
        return live !== undefined && Number.isFinite(live) ? live : 0;
    });
    if (Array.isArray(raw) && raw.length === 2) {
        return {
            curve: { kind: 'quadratic', x: values[0], y: values[1] },
            locked,
        };
    }
    if (Array.isArray(raw) && raw.length === 4) {
        const [x1, y1, x2, y2] = values;
        return { curve: { kind: 'cubic', x1, x2, y1, y2 }, locked };
    }
    return { curve: { bend: values[0] ?? 0, kind: 'bend' }, locked };
}

/** A scalar's volts: numbers, and note or frequency strings. */
function constantVolts(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value !== 'string') {
        return null;
    }
    try {
        return parseSliderValue(value).volts;
    } catch {
        return null;
    }
}

/** The lanes a keyframe value spreads over: one, or its array's length. */
export function valueLanes(value: unknown): number {
    return Array.isArray(value) ? Math.max(1, value.length) : 1;
}

/** The value lane `lane` reads: lanes past an array wrap around it. */
export function laneValue(value: unknown, lane: number): unknown {
    return Array.isArray(value) && value.length > 0
        ? value[lane % value.length]
        : value;
}

/**
 * Lanes the panel shows: the widest keyframe value, or the engine's lanes
 * when cables carry more.
 */
export function laneCount(
    keyframes: RawKeyframe[],
    live: KeyframesLive | null,
): number {
    const widest = Math.max(1, ...keyframes.map((k) => valueLanes(k.value)));
    return Math.max(widest, live?.playhead.length ?? 0);
}

/** What the engine reports a `$keyframes` showing its editor running at. */
export interface KeyframesLive {
    playhead: number[];
    value: number[];
    /** Per lane, each keyframe's value. */
    values: number[][];
    /** Per lane, each keyframe's curve controls as written. */
    curves: number[][][];
}

/** A keyframe as drawn on one lane. */
export interface KeyframeView extends CurvePoint {
    /** Written with a position, so dragging it sideways keeps its form. */
    timed: boolean;
    /** The value is a cable: drawn at its live value, never dragged. */
    driven: boolean;
    /** One value shared by every lane. */
    shared: boolean;
    /** The segment's curve is a cable or a value per lane. */
    curveLocked: boolean;
}

export function viewLane(
    params: RawKeyframesParams,
    lane: number,
    live: KeyframesLive | null,
): KeyframeView[] {
    const keyframes = decodeKeyframes(params);
    const positions = resolvePositions(keyframes.map((k) => k.position));
    return keyframes.map((kf, i) => {
        const raw = laneValue(kf.value, lane);
        const constant = constantVolts(raw);
        const reported = live?.values[lane]?.[i];
        const curve = viewCurve(kf.curve, lane, live?.curves[lane]?.[i]);
        return {
            curve: curve.curve,
            curveLocked: curve.locked,
            driven: constant === null && typeof raw !== 'string',
            position: positions[i],
            shared: !Array.isArray(kf.value),
            timed: kf.position !== null,
            value: constant ?? (Number.isFinite(reported) ? reported! : 0),
        };
    });
}

export function quantizeVolts(v: number): number {
    return (
        Math.round(Math.min(MAX_VOLTS, Math.max(MIN_VOLTS, v)) * 1000) / 1000
    );
}

export function quantizeCurve(curve: Curve): Curve {
    const round = (v: number, lo: number, hi: number) =>
        Math.round(Math.min(hi, Math.max(lo, v)) * 100) / 100;
    switch (curve.kind) {
        case 'bend':
            return { bend: round(curve.bend, -5, 5), kind: 'bend' };
        case 'quadratic':
            return {
                kind: 'quadratic',
                x: round(curve.x, 0, SPAN),
                y: round(curve.y, -OVERSHOOT, SPAN + OVERSHOOT),
            };
        case 'cubic':
            return {
                kind: 'cubic',
                x1: round(curve.x1, 0, SPAN),
                x2: round(curve.x2, 0, SPAN),
                y1: round(curve.y1, -OVERSHOOT, SPAN + OVERSHOOT),
                y2: round(curve.y2, -OVERSHOOT, SPAN + OVERSHOOT),
            };
        case 'step':
            return curve;
    }
}

export function quantizePosition(p: number): number {
    return Math.round(Math.min(1, Math.max(0, p)) * 10000) / 10000;
}

/** Literal text of a number the panel writes. */
export function formatNumber(v: number): string {
    return String(Number(v.toFixed(4)));
}
