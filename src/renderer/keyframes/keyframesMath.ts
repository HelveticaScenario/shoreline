/**
 * The curve `$keyframes` plays, computed the way the engine computes it:
 * the same position spacing and the same curves between keyframes.
 */
import { type Curve, curveValue } from './keyframesCurve';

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
        return curveValue(last.curve, last.value, first.value, local);
    }
    let idx = 0;
    while (idx < n - 2 && points[idx + 1].position <= x) {
        idx++;
    }
    const curr = points[idx];
    const next = points[idx + 1];
    const span = Math.max(next.position - curr.position, 1.1920929e-7);
    const local = Math.min(1, Math.max(0, (x - curr.position) / span));
    return curveValue(curr.curve, curr.value, next.value, local);
}
