/**
 * The handles on the graph that shape a segment's curve: a hollow circle on
 * a bend's curve halfway along, and hollow squares on the control points of
 * a quadratic or cubic, on stalks to the keyframes they pull from. Control
 * points are in 0..5 units across their segment (x its time, y its rise), so
 * a handle dragged to a spot gives the curve that puts it there.
 *
 * With wrap on, the last keyframe's segment runs across the loop into the
 * first keyframe a loop later; its handles past the right edge are drawn a
 * loop earlier. The view's volts stretch to take every handle in.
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
    STRAIGHT,
    bendControl,
    clamp,
    clampX,
    clampY,
} from './keyframesMath';
import { type KeyframeView, MAX_VOLTS, MIN_VOLTS } from './keyframesModel';

/** `bend` sits on the curve; `control` is a quadratic's control point;
 *  `start` and `end` are a cubic's, pulling from its start and end. */
export type HandleKind = 'bend' | 'control' | 'start' | 'end';

export interface CurveHandle {
    /** The keyframe whose segment the handle shapes. */
    index: number;
    kind: HandleKind;
    x: number;
    y: number;
    /** Pixels the handle is drawn left of where its segment puts it. */
    shift: number;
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

/** How many segments `points` has: one more than the gaps when wrapping. */
export function segmentCount(points: KeyframeView[], wrap: boolean): number {
    if (points.length < 2) {
        return 0;
    }
    return wrap ? points.length : points.length - 1;
}

function frameOf(
    g: KeyframesGeometry,
    points: KeyframeView[],
    index: number,
): SegmentFrame {
    const from = points[index];
    const across = index + 1 >= points.length;
    const to = across ? points[0] : points[index + 1];
    return {
        dv: to.value - from.value,
        v0: from.value,
        x0: positionToX(g, from.position),
        x1: positionToX(g, to.position + (across ? 1 : 0)),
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

/** The point on screen, a loop earlier past the right edge. */
function inView(
    g: KeyframesGeometry,
    p: { x: number; y: number },
): { x: number; y: number; shift: number } {
    const shift = p.x > g.right ? g.right - g.left : 0;
    return { shift, x: p.x - shift, y: p.y };
}

/**
 * The volts a view must span to show every lane's curve handles: -5..5,
 * stretched to whole volts past the highest and lowest control point. A
 * bezier stays within its control points, so this takes in every curve.
 */
export function viewRange(
    lanes: KeyframeView[][],
    wrap: boolean,
): [number, number] {
    let lo = MIN_VOLTS;
    let hi = MAX_VOLTS;
    for (const points of lanes) {
        for (let i = 0; i < segmentCount(points, wrap); i++) {
            const from = points[i];
            const to = points[(i + 1) % points.length];
            const c = from.curve;
            const ys =
                c.kind === 'quadratic'
                    ? [c.y]
                    : c.kind === 'cubic'
                      ? [c.y1, c.y2]
                      : [];
            for (const y of ys) {
                const v =
                    from.value + ((to.value - from.value) * clampY(y)) / SPAN;
                lo = Math.min(lo, Math.floor(v));
                hi = Math.max(hi, Math.ceil(v));
            }
        }
    }
    return [lo, hi];
}

/** The handles of every segment the panel may reshape. */
export function curveHandles(
    g: KeyframesGeometry,
    points: KeyframeView[],
    wrap: boolean,
): CurveHandle[] {
    const handles: CurveHandle[] = [];
    for (let i = 0; i < segmentCount(points, wrap); i++) {
        const curve = points[i].curve;
        if (points[i].curveLocked) {
            continue;
        }
        const f = frameOf(g, points, i);
        const at = (
            kind: HandleKind,
            ux: number,
            uy: number,
            ends: { x: number; y: number }[],
        ) => {
            const p = inView(g, toScreen(g, f, ux, uy));
            handles.push({
                anchors: ends.map((e) => ({ x: e.x - p.shift, y: e.y })),
                index: i,
                kind,
                ...p,
            });
        };
        const start = toScreen(g, f, 0, 0);
        const end = toScreen(g, f, SPAN, SPAN);
        switch (curve.kind) {
            case 'bend': {
                // Halfway along, a quadratic sits midway between its control
                // point and its ends' midpoint.
                const q = bendControl(curve.bend);
                at('bend', q.x / 2 + SPAN / 4, q.y / 2 + SPAN / 4, []);
                break;
            }
            case 'quadratic':
                at('control', clampX(curve.x), clampY(curve.y), [start, end]);
                break;
            case 'cubic':
                at('start', clampX(curve.x1), clampY(curve.y1), [start]);
                at('end', clampX(curve.x2), clampY(curve.y2), [end]);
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
    handle: Pick<CurveHandle, 'index' | 'kind' | 'shift'>,
    x: number,
    y: number,
): Curve {
    const curve = points[handle.index].curve;
    const u = toUnits(g, frameOf(g, points, handle.index), x + handle.shift, y);
    if (!u) {
        return curve;
    }
    switch (handle.kind) {
        case 'bend':
            // The handle sits at height 2.5 - bend / 4 units.
            return {
                bend: clamp(SPAN * 2 - 4 * u.y, -MAX_BEND, MAX_BEND),
                kind: 'bend',
            };
        case 'control':
            return { kind: 'quadratic', x: clampX(u.x), y: clampY(u.y) };
        case 'start':
        case 'end': {
            const cubic = curve.kind === 'cubic' ? curve : STRAIGHT;
            if (cubic.kind !== 'cubic') {
                return curve;
            }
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
    wrap: boolean,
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
    const count = segmentCount(points, wrap);
    const atStart = handle.kind === 'start';
    let other = atStart ? handle.index - 1 : handle.index + 1;
    if (wrap) {
        other = (other + count) % count;
    }
    if (other < 0 || other >= count || other === handle.index) {
        return null;
    }
    const n = points[other].curve;
    if (points[other].curveLocked || n.kind !== 'cubic') {
        return null;
    }
    // Each segment's frame places the shared keyframe at its own end: the
    // start of the later segment, the end of the earlier one.
    const f = frameOf(g, points, handle.index);
    const nf = frameOf(g, points, other);
    const pivot = atStart ? toScreen(g, f, 0, 0) : toScreen(g, f, SPAN, SPAN);
    const npivot = atStart
        ? toScreen(g, nf, SPAN, SPAN)
        : toScreen(g, nf, 0, 0);
    const moved = atStart
        ? toScreen(g, f, curve.x1, curve.y1)
        : toScreen(g, f, curve.x2, curve.y2);
    const dx = moved.x - pivot.x;
    const dy = moved.y - pivot.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) {
        return null;
    }
    const current = atStart
        ? toScreen(g, nf, n.x2, n.y2)
        : toScreen(g, nf, n.x1, n.y1);
    const reach = mirrored
        ? length
        : Math.hypot(current.x - npivot.x, current.y - npivot.y);
    const u = toUnits(
        g,
        nf,
        npivot.x - (dx / length) * reach,
        npivot.y - (dy / length) * reach,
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
