/**
 * The handles on the graph that shape a segment's curve: a hollow circle on
 * a bend's curve halfway along, and hollow squares on stalks for a bezier's
 * handles, hanging from where they do in the curve: a cubic's from its
 * keyframes, a quadratic's from the middle of the line between them.
 *
 * A bezier handle at full length is drawn reaching across its whole segment
 * flat, or `handleRadius` pixels straight up or down: the graph's room past
 * -5..5, so it always stays in view, however far its curve bends.
 *
 * With wrap on, the last keyframe's segment runs across the loop into the
 * first keyframe a loop later; its handles past the right edge are drawn a
 * loop earlier.
 */
import {
    HANDLE_ROOM,
    type KeyframesGeometry,
    positionToX,
    voltsToY,
    yToVolts,
} from './keyframesCanvas';
import { type Curve, KNOB, bendTo, clamp, controlsOf } from './keyframesCurve';
import type { KeyframeView } from './keyframesModel';

/** `bend` sits on the curve; `control` is a quadratic's control point;
 *  `start` and `end` are a cubic's handles at its start and end. */
export type HandleKind = 'bend' | 'control' | 'start' | 'end';

export interface CurveHandle {
    /** The keyframe whose segment the handle shapes. */
    index: number;
    kind: HandleKind;
    x: number;
    y: number;
    /** Pixels the handle is drawn left of where its segment puts it. */
    shift: number;
    /** Where the handle hangs from, drawn as a stalk to it. */
    anchors: { x: number; y: number }[];
    /** A cable or a value per lane sets it: it follows the curve as it
     *  plays, but is never dragged. */
    locked: boolean;
}

export const HANDLE_HIT_RADIUS = 8;

/** One segment: its ends on screen and in volts. */
interface Segment {
    x0: number;
    x1: number;
    from: number;
    to: number;
}

/** How many segments `points` has: one more than the gaps when wrapping. */
export function segmentCount(points: KeyframeView[], wrap: boolean): number {
    if (points.length < 2) {
        return 0;
    }
    return wrap ? points.length : points.length - 1;
}

function segmentOf(
    g: KeyframesGeometry,
    points: KeyframeView[],
    index: number,
): Segment {
    const start = points[index];
    const across = index + 1 >= points.length;
    const end = across ? points[0] : points[index + 1];
    return {
        from: start.value,
        to: end.value,
        x0: positionToX(g, start.position),
        x1: positionToX(g, end.position + (across ? 1 : 0)),
    };
}

/** Pixels a bezier handle at full length reaches from where it hangs. */
export function handleRadius(g: KeyframesGeometry): number {
    return voltsToY(g, 0) - voltsToY(g, HANDLE_ROOM);
}

type Point = { x: number; y: number };

/** Where a handle's stalk hangs from, and which way its angle 0 points. */
interface Mount {
    at: Point;
    /** Pixels a handle at full length reaches along time: the segment's
     *  width. */
    span: number;
    /** The cubic's end handle points back in time. */
    back: boolean;
    /** The quadratic's angle 0 points up, sweeping ±180°; a cubic's points
     *  along time, sweeping ±90°. */
    upright: boolean;
}

/** The screen point of a handle of `length` and `angle` on `mount`. */
function dialPoint(
    g: KeyframesGeometry,
    mount: Mount,
    length: number,
    angle: number,
): Point {
    const r = Math.min(KNOB, Math.max(0, length)) / KNOB;
    const a = (Math.max(-KNOB, Math.min(KNOB, angle)) / KNOB) * Math.PI;
    // The quadratic's control point keeps within the segment's time, as
    // the engine holds it.
    const along = mount.upright
        ? clamp(r * Math.sin(a), -0.5, 0.5)
        : r * Math.cos(a / 2);
    const up = r * (mount.upright ? Math.cos(a) : Math.sin(a / 2));
    return {
        x: mount.at.x + along * mount.span * (mount.back ? -1 : 1),
        y: mount.at.y - up * handleRadius(g),
    };
}

/** The length and angle that put a handle on `mount` at screen `p`. */
function dialAt(
    g: KeyframesGeometry,
    mount: Mount,
    p: Point,
): { length: number; angle: number } {
    // In units of full length on each axis; a segment with no width has
    // nowhere to reach along time.
    const reach =
        mount.span > 1e-6
            ? ((p.x - mount.at.x) * (mount.back ? -1 : 1)) / mount.span
            : 0;
    // A cubic handle only reaches forward in time from its keyframe; the
    // quadratic's control point stays within the segment.
    const along = mount.upright ? clamp(reach, -0.5, 0.5) : Math.max(0, reach);
    const up = (mount.at.y - p.y) / handleRadius(g);
    const r = Math.min(1, Math.hypot(along, up));
    const angle = mount.upright
        ? Math.atan2(along, up) / Math.PI
        : Math.atan2(up, along) / (Math.PI / 2);
    return { angle: angle * KNOB, length: r * KNOB };
}

/** The mounts of a segment's bezier handles. */
function mountsOf(
    g: KeyframesGeometry,
    seg: Segment,
): { start: Mount; end: Mount; middle: Mount } {
    const start = { x: seg.x0, y: voltsToY(g, seg.from) };
    const end = { x: seg.x1, y: voltsToY(g, seg.to) };
    const span = seg.x1 - seg.x0;
    return {
        end: { at: end, back: true, span, upright: false },
        middle: {
            at: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
            back: false,
            span,
            upright: true,
        },
        start: { at: start, back: false, span, upright: false },
    };
}

/** The handles of every segment, those the panel may reshape and those a
 *  cable moves. */
export function curveHandles(
    g: KeyframesGeometry,
    points: KeyframeView[],
    wrap: boolean,
): CurveHandle[] {
    const handles: CurveHandle[] = [];
    for (let i = 0; i < segmentCount(points, wrap); i++) {
        const locked = points[i].curveLocked;
        const curve = points[i].curve;
        const seg = segmentOf(g, points, i);
        const mounts = mountsOf(g, seg);
        const add = (kind: HandleKind, at: Point, anchor: Point | null) => {
            // A wrap segment's handle past the right edge is drawn a loop
            // earlier, on the left, with its stalk.
            const shift = at.x > g.right + 0.5 ? g.right - g.left : 0;
            handles.push({
                anchors: anchor ? [{ x: anchor.x - shift, y: anchor.y }] : [],
                index: i,
                kind,
                locked,
                shift,
                x: at.x - shift,
                y: at.y,
            });
        };
        switch (curve.kind) {
            case 'bend': {
                // Halfway along, a quadratic sits midway between its control
                // point and its ends' midpoint.
                const [c] = controlsOf(curve, seg.from, seg.to);
                add(
                    'bend',
                    {
                        x: (seg.x0 + seg.x1) / 2,
                        y: voltsToY(g, c.volts / 2 + (seg.from + seg.to) / 4),
                    },
                    null,
                );
                break;
            }
            case 'quadratic':
                add(
                    'control',
                    dialPoint(g, mounts.middle, curve.length, curve.angle),
                    mounts.middle.at,
                );
                break;
            case 'cubic':
                add(
                    'start',
                    dialPoint(g, mounts.start, curve.l1, curve.a1),
                    mounts.start.at,
                );
                add(
                    'end',
                    dialPoint(g, mounts.end, curve.l2, curve.a2),
                    mounts.end.at,
                );
                break;
        }
    }
    return handles;
}

/** The draggable handle under `(x, y)`, nearest first, or null. */
export function hitHandle(
    handles: CurveHandle[],
    x: number,
    y: number,
): CurveHandle | null {
    let best: CurveHandle | null = null;
    let bestDist = HANDLE_HIT_RADIUS ** 2;
    for (const h of handles) {
        if (h.locked) {
            continue;
        }
        const d = (h.x - x) ** 2 + (h.y - y) ** 2;
        if (d <= bestDist) {
            best = h;
            bestDist = d;
        }
    }
    return best;
}

/** The curve that puts `handle` at screen `(x, y)`, as near as it reaches. */
export function curveForHandle(
    g: KeyframesGeometry,
    points: KeyframeView[],
    handle: Pick<CurveHandle, 'index' | 'kind' | 'shift'>,
    x: number,
    y: number,
): Curve {
    const curve = points[handle.index].curve;
    const seg = segmentOf(g, points, handle.index);
    const mounts = mountsOf(g, seg);
    const p = { x: x + handle.shift, y };
    switch (handle.kind) {
        case 'bend':
            // The control point is twice as far from the ends' midpoint as
            // the curve's halfway point.
            return bendTo(
                2 * yToVolts(g, y) - (seg.from + seg.to) / 2,
                seg.from,
                seg.to,
            );
        case 'control': {
            const { length, angle } = dialAt(g, mounts.middle, p);
            return { angle, kind: 'quadratic', length };
        }
        case 'start':
        case 'end': {
            if (curve.kind !== 'cubic') {
                return curve;
            }
            if (handle.kind === 'start') {
                const { length, angle } = dialAt(g, mounts.start, p);
                return { ...curve, a1: angle, l1: length };
            }
            const { length, angle } = dialAt(g, mounts.end, p);
            return { ...curve, a2: angle, l2: length };
        }
    }
}

/**
 * The neighbouring cubic's handle across the keyframe a cubic `handle` hangs
 * from, turned to point straight away from `curve`'s handle on screen: at
 * its own length, or at the same length when `mirrored`. Null when there is
 * no such neighbour, or no way to point.
 */
export function neighbourCurve(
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
    if (other < 0 || other >= count) {
        return null;
    }
    const n = points[other].curve;
    if (points[other].curveLocked || n.kind !== 'cubic') {
        return null;
    }
    // The shared keyframe is the start of the later segment and the end of
    // the earlier one.
    const mount = mountsOf(g, segmentOf(g, points, handle.index));
    const nmount = mountsOf(g, segmentOf(g, points, other));
    const mine = atStart ? mount.start : mount.end;
    const theirs = atStart ? nmount.end : nmount.start;
    const moved = atStart
        ? dialPoint(g, mine, curve.l1, curve.a1)
        : dialPoint(g, mine, curve.l2, curve.a2);
    const dx = moved.x - mine.at.x;
    const dy = moved.y - mine.at.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) {
        return null;
    }
    const own = atStart
        ? dialPoint(g, theirs, n.l2, n.a2)
        : dialPoint(g, theirs, n.l1, n.a1);
    const reach = mirrored
        ? length
        : Math.hypot(own.x - theirs.at.x, own.y - theirs.at.y);
    const target = {
        x: theirs.at.x - (dx / length) * reach,
        y: theirs.at.y - (dy / length) * reach,
    };
    const { length: l, angle } = dialAt(g, theirs, target);
    return {
        curve: atStart
            ? { ...n, a2: angle, l2: l }
            : { ...n, a1: angle, l1: l },
        index: other,
    };
}
