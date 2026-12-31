/**
 * The panel's view of a `$keyframes` call's params, decoded from the
 * `appliedPatch` params, and the canonical form the panel sends back to the
 * engine. The DSL hands every keyframe over as a tuple: `[value]`,
 * `[value, position]`, `[value, position, curve]` or `[value, null, curve]`.
 * A curve is a bend, `[bend]` with a bend per lane, a quadratic
 * `[length, angle]` or a cubic `[length1, angle1, length2, angle2]`.
 */
import { tryParseSliderValue } from '../../shared/dsl/sliderUnits';
import { type Curve, KNOB, MAX_BEND, straightCubic } from './keyframesCurve';
import { type CurvePoint, resolvePositions } from './keyframesMath';

export interface RawKeyframesParams {
    keyframes: unknown[];
    wrap?: boolean;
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
export function encodeCurve(curve: Curve): number | number[] {
    switch (curve.kind) {
        case 'bend':
            return curve.bend;
        case 'quadratic':
            return [curve.length, curve.angle];
        case 'cubic':
            return [curve.l1, curve.a1, curve.l2, curve.a2];
    }
}

/** The signals a written curve reads: a bend, or its handles' lengths and
 *  angles. */
function curveControls(raw: unknown): unknown[] {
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
    straight: Curve,
): CurveView {
    if (raw === null || raw === undefined) {
        return { curve: straight, locked: false };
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
            curve: { angle: values[1], kind: 'quadratic', length: values[0] },
            locked,
        };
    }
    if (Array.isArray(raw) && raw.length === 4) {
        const [l1, a1, l2, a2] = values;
        return { curve: { a1, a2, kind: 'cubic', l1, l2 }, locked };
    }
    return { curve: { bend: values[0] ?? 0, kind: 'bend' }, locked };
}

/** Whether the last keyframe curves across the loop into the first. */
export function wraps(params: RawKeyframesParams): boolean {
    return params.wrap !== false;
}

/** A scalar's volts: numbers, and note or frequency strings. */
function constantVolts(value: unknown): number | null {
    return tryParseSliderValue(value)?.volts ?? null;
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
    /** The keyframe writes a curve; without one its segment is straight. */
    curveWritten: boolean;
}

export function viewLane(
    params: RawKeyframesParams,
    lane: number,
    live: KeyframesLive | null,
): KeyframeView[] {
    const keyframes = decodeKeyframes(params);
    const positions = resolvePositions(keyframes.map((k) => k.position));
    const values = keyframes.map((kf, i) => {
        const constant = constantVolts(laneValue(kf.value, lane));
        const reported = live?.values[lane]?.[i];
        return constant ?? (Number.isFinite(reported) ? reported! : 0);
    });
    return keyframes.map((kf, i) => {
        const raw = laneValue(kf.value, lane);
        // The last keyframe's segment is the wrap's, into the first.
        const next = values[(i + 1) % values.length];
        const curve = viewCurve(
            kf.curve,
            lane,
            live?.curves[lane]?.[i],
            straightCubic(values[i], next),
        );
        return {
            curve: curve.curve,
            curveLocked: curve.locked,
            curveWritten: kf.curve !== null && kf.curve !== undefined,
            driven: constantVolts(raw) === null && typeof raw !== 'string',
            position: positions[i],
            shared: !Array.isArray(kf.value),
            timed: kf.position !== null,
            value: values[i],
        };
    });
}

/** Every lane's keyframes. */
export function viewLanes(
    params: RawKeyframesParams,
    live: KeyframesLive | null,
): KeyframeView[][] {
    return Array.from(
        { length: laneCount(decodeKeyframes(params), live) },
        (_, lane) => viewLane(params, lane, live),
    );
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
            return {
                bend: round(curve.bend, -MAX_BEND, MAX_BEND),
                kind: 'bend',
            };
        case 'quadratic':
            return {
                angle: round(curve.angle, -KNOB, KNOB),
                kind: 'quadratic',
                length: round(curve.length, 0, KNOB),
            };
        case 'cubic':
            return {
                a1: round(curve.a1, -KNOB, KNOB),
                a2: round(curve.a2, -KNOB, KNOB),
                kind: 'cubic',
                l1: round(curve.l1, 0, KNOB),
                l2: round(curve.l2, 0, KNOB),
            };
    }
}

export function quantizePosition(p: number): number {
    return Math.round(Math.min(1, Math.max(0, p)) * 10000) / 10000;
}

/** Literal text of a number the panel writes. */
export function formatNumber(v: number): string {
    return String(Number(v.toFixed(4)));
}
