/**
 * Pointer gestures on the keyframe graph: drag a keyframe (Alt keeps it on
 * the axis it first moved along, Shift moves its position off the grid),
 * double-click a keyframe to remove it or empty space to add one, click the
 * curve to pick the segment whose form the toolbar sets, and drag a curve
 * handle to shape its segment. In pen mode a drag paints grid cells
 * instead. Ctrl- (or Cmd-) dragging a cubic handle
 * mirrors its neighbour's across the keyframe; Ctrl+Shift-dragging turns
 * the neighbour to keep the curve smooth but leaves its length.
 */
import type React from 'react';
import { useRef } from 'react';

import {
    type KeyframesGeometry,
    hitPoint,
    hitSegment,
    xToPosition,
    yToVolts,
} from './keyframesCanvas';
import {
    type CurveHandle,
    type HandleKind,
    curveForHandle,
    hitHandle,
    linkedCurve,
} from './keyframesHandles';
import type { Curve } from './keyframesMath';
import type { KeyframeView } from './keyframesModel';
import type { KeyframeMove } from './keyframesPanelRuntime';
import type { ChangePhase } from '../inlinePanel/gestures';

/** Pixels a pointer moves along an axis before the drag moves that axis. */
const AXIS_DEADBAND = 3;
interface HandleDrag {
    index: number;
    kind: HandleKind;
    pointerId: number;
    shift: number;
    startX: number;
    startY: number;
    moved: boolean;
    curve: Curve | null;
    /** The neighbour's curve the link last turned. */
    linked: { index: number; curve: Curve } | null;
}

interface Drag {
    index: number;
    pointerId: number;
    startX: number;
    startY: number;
    movedX: boolean;
    movedY: boolean;
    lock: 'x' | 'y' | null;
}

export interface KeyframesGestureProps {
    canvasRef: React.RefObject<HTMLCanvasElement | null>;
    rootRef: React.RefObject<HTMLDivElement | null>;
    geometry: KeyframesGeometry | null;
    points: KeyframeView[];
    handles: CurveHandle[];
    grid: number;
    wrap: boolean;
    /** Drags paint the grid. */
    pen: boolean;
    onDraw: (position: number, volts: number, phase: ChangePhase) => void;
    setHovered: (index: number | null) => void;
    setActiveHandle: (key: string | null) => void;
    onSelect: (index: number | null) => void;
    onMove: (index: number, move: KeyframeMove, phase: ChangePhase) => void;
    onCurve: (index: number, curve: Curve, phase: ChangePhase) => void;
    onAdd: (position: number, value: number) => void;
    onRemove: (index: number) => void;
}

export function snapPosition(p: number, grid: number, free: boolean): number {
    return free || grid <= 0 ? p : Math.round(p * grid) / grid;
}

export function useKeyframesGestures(props: KeyframesGestureProps) {
    const drag = useRef<Drag | null>(null);
    const handleDrag = useRef<HandleDrag | null>(null);
    /** The pointer painting a pen stroke. */
    const drawing = useRef<number | null>(null);

    const local = (e: React.PointerEvent | React.MouseEvent) => {
        const rect = props.canvasRef.current!.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const g = props.geometry;
        if (!g || e.button !== 0) {
            return;
        }
        props.rootRef.current?.focus({ preventScroll: true });
        const { x, y } = local(e);
        if (props.pen) {
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = e.pointerId;
            props.onDraw(xToPosition(g, x), yToVolts(g, y), 'move');
            return;
        }
        const hit = hitPoint(g, props.points, x, y);
        const handle = hit === null ? hitHandle(props.handles, x, y) : null;
        if (handle) {
            props.onSelect(handle.index);
            e.currentTarget.setPointerCapture(e.pointerId);
            handleDrag.current = {
                curve: null,
                index: handle.index,
                kind: handle.kind,
                linked: null,
                moved: false,
                pointerId: e.pointerId,
                shift: handle.shift,
                startX: x,
                startY: y,
            };
            return;
        }
        if (hit === null) {
            props.onSelect(hitSegment(g, props.points, props.wrap, x, y));
            return;
        }
        props.onSelect(hit);
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
            index: hit,
            lock: null,
            movedX: false,
            movedY: false,
            pointerId: e.pointerId,
            startX: x,
            startY: y,
        };
    };

    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const g = props.geometry;
        if (!g) {
            return;
        }
        const { x, y } = local(e);
        if (drawing.current === e.pointerId) {
            props.onDraw(xToPosition(g, x), yToVolts(g, y), 'move');
            return;
        }
        const h = handleDrag.current;
        if (h && h.pointerId === e.pointerId) {
            if (
                Math.abs(x - h.startX) > AXIS_DEADBAND ||
                Math.abs(y - h.startY) > AXIS_DEADBAND
            ) {
                h.moved = true;
            }
            if (h.moved) {
                h.curve = curveForHandle(g, props.points, h, x, y);
                props.onCurve(h.index, h.curve, 'move');
                h.linked =
                    e.ctrlKey || e.metaKey
                        ? linkedCurve(
                              g,
                              props.points,
                              props.wrap,
                              h,
                              h.curve,
                              !e.shiftKey,
                          )
                        : null;
                if (h.linked) {
                    props.onCurve(h.linked.index, h.linked.curve, 'move');
                }
            }
            return;
        }
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) {
            const point = hitPoint(g, props.points, x, y);
            const handle =
                point === null ? hitHandle(props.handles, x, y) : null;
            props.setHovered(point);
            props.setActiveHandle(
                handle ? `${handle.index}:${handle.kind}` : null,
            );
            return;
        }
        const dx = Math.abs(x - d.startX);
        const dy = Math.abs(y - d.startY);
        if (dx > AXIS_DEADBAND) {
            d.movedX = true;
        }
        if (dy > AXIS_DEADBAND) {
            d.movedY = true;
        }
        if (!e.altKey) {
            d.lock = null;
        } else if (d.lock === null && (d.movedX || d.movedY)) {
            d.lock = dx >= dy ? 'x' : 'y';
        }
        const move: KeyframeMove = {};
        if (d.movedX && d.lock !== 'y') {
            move.position = snapPosition(
                xToPosition(g, x),
                props.grid,
                e.shiftKey,
            );
        }
        if (d.movedY && d.lock !== 'x') {
            move.value = yToVolts(g, y);
        }
        if (move.position !== undefined || move.value !== undefined) {
            props.onMove(d.index, move, 'move');
        }
    };

    const endDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const g = props.geometry;
        if (drawing.current === e.pointerId) {
            drawing.current = null;
            if (g) {
                const { x, y } = local(e);
                props.onDraw(xToPosition(g, x), yToVolts(g, y), 'commit');
            }
            return;
        }
        const h = handleDrag.current;
        if (h && h.pointerId === e.pointerId) {
            handleDrag.current = null;
            if (h.linked) {
                props.onCurve(h.linked.index, h.linked.curve, 'move');
            }
            if (h.curve) {
                props.onCurve(h.index, h.curve, 'commit');
            }
            return;
        }
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) {
            return;
        }
        drag.current = null;
        props.onMove(d.index, {}, 'commit');
    };

    const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const g = props.geometry;
        if (!g || props.pen) {
            return;
        }
        const { x, y } = local(e);
        const hit = hitPoint(g, props.points, x, y);
        if (hit !== null) {
            props.onRemove(hit);
        } else {
            props.onAdd(
                snapPosition(xToPosition(g, x), props.grid, e.shiftKey),
                yToVolts(g, y),
            );
        }
    };

    return {
        onDoubleClick,
        onPointerCancel: endDrag,
        onPointerDown,
        onPointerMove,
        onPointerUp: endDrag,
    };
}
