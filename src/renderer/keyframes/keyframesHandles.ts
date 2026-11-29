/**
 * The handles on the graph that shape a segment's curve: a hollow circle on
 * a bend's curve halfway along, and hollow squares on the control points of
 * a quadratic or cubic, on stalks to the keyframes they pull from. Control
 * points are in 0..5 units across their segment (x its time, y its rise), so
 * a handle dragged to a spot gives the curve that puts it there.
 */
import {
    type KeyframesGeometry,
    positionToX,
    voltsToY,
    yToVolts,
} from './keyframesCanvas';
import {
    type Curve,
    MAX_BEND,
    SPAN,
    bendControl,
    clamp,
    clampX,
    clampY,
} from './keyframesMath';
import type { KeyframeView } from './keyframesModel';

/** `bend` sits on the curve; `control` is a quadratic's control point;
 *  `start` and `end` are a cubic's, pulling from its start and end. */
export type HandleKind = 'bend' | 'control' | 'start' | 'end';

export interface CurveHandle {
    /** The keyframe whose segment the handle shapes. */
    index: number;
    kind: HandleKind;
    x: number;
    y: number;
    /** The keyframes the handle is drawn on stalks from. */
    anchors: { x: number; y: number }[];
}

export const HANDLE_HIT_RADIUS = 8;

/** Screen mapping of one segment's 0..5 units. */
interface SegmentFrame {
    x0: number;
    x1: number;
    v0: number;
    dv: number;
}

function frameOf(
    g: KeyframesGeometry,
    points: KeyframeView[],
    index: number,
): SegmentFrame {
    const from = points[index];
    const to = points[index + 1];
    return {
        dv: to.value - from.value,
        v0: from.value,
        x0: positionToX(g, from.position),
        x1: positionToX(g, to.position),
    };
}

function toScreen(
    g: KeyframesGeometry,
    f: SegmentFrame,
    ux: number,
    uy: number,
): { x: number; y: number } {
    return {
        x: f.x0 + ((f.x1 - f.x0) * ux) / SPAN,
        y: voltsToY(g, f.v0 + (f.dv * uy) / SPAN),
    };
}

/** A screen point in the segment's units, or null where its span is flat. */
function toUnits(
    g: KeyframesGeometry,
    f: SegmentFrame,
    x: number,
    y: number,
): { x: number; y: number } | null {
    if (Math.abs(f.x1 - f.x0) < 1e-6 || Math.abs(f.dv) < 1e-6) {
        return null;
    }
    return {
        x: (SPAN * (x - f.x0)) / (f.x1 - f.x0),
        y: (SPAN * (yToVolts(g, y) - f.v0)) / f.dv,
    };
}

/** The handles of every segment the panel may reshape. */
export function curveHandles(
    g: KeyframesGeometry,
    points: KeyframeView[],
): CurveHandle[] {
    const handles: CurveHandle[] = [];
    for (let i = 0; i < points.length - 1; i++) {
        const curve = points[i].curve;
        if (points[i].curveLocked || curve.kind === 'step') {
            continue;
        }
        const f = frameOf(g, points, i);
        const start = toScreen(g, f, 0, 0);
        const end = toScreen(g, f, SPAN, SPAN);
        const at = (kind: HandleKind, ux: number, uy: number) => ({
            index: i,
            kind,
            ...toScreen(g, f, ux, uy),
        });
        switch (curve.kind) {
            case 'bend': {
                // Halfway along, a quadratic sits midway between its control
                // point and its ends' midpoint.
                const q = bendControl(curve.bend);
                handles.push({
                    ...at('bend', q.x / 2 + SPAN / 4, q.y / 2 + SPAN / 4),
                    anchors: [],
                });
                break;
            }
            case 'quadratic':
                handles.push({
                    ...at('control', clampX(curve.x), clampY(curve.y)),
                    anchors: [start, end],
                });
                break;
            case 'cubic':
                handles.push(
                    {
                        ...at('start', clampX(curve.x1), clampY(curve.y1)),
                        anchors: [start],
                    },
                    {
                        ...at('end', clampX(curve.x2), clampY(curve.y2)),
                        anchors: [end],
                    },
                );
                break;
        }
    }
    return handles;
}

/** The handle under `(x, y)`, nearest first, or null. */
export function hitHandle(
    handles: CurveHandle[],
    x: number,
    y: number,
): CurveHandle | null {
    let best: CurveHandle | null = null;
    let bestDist = HANDLE_HIT_RADIUS ** 2;
    for (const h of handles) {
        const d = (h.x - x) ** 2 + (h.y - y) ** 2;
        if (d <= bestDist) {
            best = h;
            bestDist = d;
        }
    }
    return best;
}

/**
 * The curve that puts `handle` at screen `(x, y)`, as near as its range
 * allows. A flat segment has no rise to place a point in, so its curve
 * stays as it is.
 */
export function curveForHandle(
    g: KeyframesGeometry,
    points: KeyframeView[],
    handle: Pick<CurveHandle, 'index' | 'kind'>,
    x: number,
    y: number,
): Curve {
    const curve = points[handle.index].curve;
    const u = toUnits(g, frameOf(g, points, handle.index), x, y);
    if (!u) {
        return curve;
    }
    switch (handle.kind) {
        case 'bend':
            // The control point is twice the way from the ends' midpoint to
            // the pointer; a bend is how far it sits off the diagonal.
            return {
                bend: clamp(2 * (u.x - u.y), -MAX_BEND, MAX_BEND),
                kind: 'bend',
            };
        case 'control':
            return { kind: 'quadratic', x: clampX(u.x), y: clampY(u.y) };
        case 'start':
        case 'end': {
            const cubic =
                curve.kind === 'cubic'
                    ? curve
                    : {
                          kind: 'cubic' as const,
                          x1: SPAN / 3,
                          x2: (2 * SPAN) / 3,
                          y1: SPAN / 3,
                          y2: (2 * SPAN) / 3,
                      };
            return handle.kind === 'start'
                ? { ...cubic, x1: clampX(u.x), y1: clampY(u.y) }
                : { ...cubic, x2: clampX(u.x), y2: clampY(u.y) };
        }
    }
}

/**
 * The neighbouring cubic's handle across the keyframe a cubic `handle` pulls
 * from, turned to keep the curve smooth through it: pointing straight away
 * from `curve`'s handle, at its own length, or at the same length when
 * `mirrored`. Null when there is no such neighbour, or no way to point.
 */
export function linkedCurve(
    g: KeyframesGeometry,
    points: KeyframeView[],
    handle: Pick<CurveHandle, 'index' | 'kind'>,
    curve: Curve,
    mirrored: boolean,
): { index: number; curve: Curve } | null {
    if (
        curve.kind !== 'cubic' ||
        (handle.kind !== 'start' && handle.kind !== 'end')
    ) {
        return null;
    }
    const atStart = handle.kind === 'start';
    const other = atStart ? handle.index - 1 : handle.index + 1;
    const neighbour = points[other];
    if (
        other < 0 ||
        other >= points.length - 1 ||
        neighbour.curveLocked ||
        neighbour.curve.kind !== 'cubic'
    ) {
        return null;
    }
    const keyframe = points[atStart ? handle.index : handle.index + 1];
    const pivot = {
        x: positionToX(g, keyframe.position),
        y: voltsToY(g, keyframe.value),
    };
    const f = frameOf(g, points, handle.index);
    const moved = atStart
        ? toScreen(g, f, curve.x1, curve.y1)
        : toScreen(g, f, curve.x2, curve.y2);
    const dx = moved.x - pivot.x;
    const dy = moved.y - pivot.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) {
        return null;
    }
    const nf = frameOf(g, points, other);
    const n = neighbour.curve;
    const current = atStart
        ? toScreen(g, nf, n.x2, n.y2)
        : toScreen(g, nf, n.x1, n.y1);
    const reach = mirrored
        ? length
        : Math.hypot(current.x - pivot.x, current.y - pivot.y);
    const u = toUnits(
        g,
        nf,
        pivot.x - (dx / length) * reach,
        pivot.y - (dy / length) * reach,
    );
    if (!u) {
        return null;
    }
    const x = clampX(u.x);
    const y = clampY(u.y);
    return {
        curve: atStart ? { ...n, x2: x, y2: y } : { ...n, x1: x, y1: y },
        index: other,
    };
}
