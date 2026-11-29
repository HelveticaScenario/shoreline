/** Geometry and drawing of the keyframe editor's graph. */
import type { CurveHandle } from './keyframesHandles';
import { valueAt } from './keyframesMath';
import { type KeyframeView, MAX_VOLTS, MIN_VOLTS } from './keyframesModel';

export const POINT_RADIUS = 4;

export interface KeyframesGeometry {
    width: number;
    height: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
    /** The volts at the bottom and top: the keyframes' -5..5, stretched to
     *  take in curve handles beyond it. */
    minVolts: number;
    maxVolts: number;
}

export function makeGeometry(
    width: number,
    height: number,
    [minVolts, maxVolts]: readonly [number, number] = [MIN_VOLTS, MAX_VOLTS],
): KeyframesGeometry {
    return {
        bottom: height - 8,
        height,
        left: 30,
        maxVolts,
        minVolts,
        right: width - 10,
        top: 8,
        width,
    };
}

export function positionToX(g: KeyframesGeometry, p: number): number {
    return g.left + p * (g.right - g.left);
}

export function xToPosition(g: KeyframesGeometry, x: number): number {
    return Math.min(1, Math.max(0, (x - g.left) / (g.right - g.left)));
}

export function voltsToY(g: KeyframesGeometry, v: number): number {
    return (
        g.top +
        ((g.maxVolts - v) / (g.maxVolts - g.minVolts)) * (g.bottom - g.top)
    );
}

/** The volts at `y`, past -5..5 where the view stretches beyond it. */
export function yToVolts(g: KeyframesGeometry, y: number): number {
    return (
        g.maxVolts -
        ((y - g.top) / (g.bottom - g.top)) * (g.maxVolts - g.minVolts)
    );
}

/** The keyframe under `(x, y)`, nearest first, or null. */
export function hitPoint(
    g: KeyframesGeometry,
    points: KeyframeView[],
    x: number,
    y: number,
): number | null {
    let best: number | null = null;
    let bestDist = (POINT_RADIUS + 4) ** 2;
    points.forEach((p, i) => {
        const d =
            (positionToX(g, p.position) - x) ** 2 +
            (voltsToY(g, p.value) - y) ** 2;
        if (d <= bestDist) {
            best = i;
            bestDist = d;
        }
    });
    return best;
}

/** The keyframe whose segment runs under `x`, near the curve, or null. */
export function hitSegment(
    g: KeyframesGeometry,
    points: KeyframeView[],
    wrap: boolean,
    x: number,
    y: number,
): number | null {
    if (points.length < 2) {
        return null;
    }
    const p = xToPosition(g, x);
    if (Math.abs(voltsToY(g, valueAt(points, p, wrap)) - y) > 6) {
        return null;
    }
    const last = points.length - 1;
    if (wrap && (p < points[0].position || p >= points[last].position)) {
        return last;
    }
    for (let i = points.length - 2; i >= 0; i--) {
        if (points[i].position <= p) {
            return i;
        }
    }
    return null;
}

export interface KeyframesColors {
    grid: string;
    text: string;
    curve: string;
    accent: string;
    playhead: string;
    font: string;
}

export function readKeyframesColors(): KeyframesColors {
    const s = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string) =>
        s.getPropertyValue(name).trim() || fallback;
    return {
        accent: v('--accent-primary', '#4fc3f7'),
        curve: v('--text-primary', '#e6e6e6'),
        font: v('--font-mono', 'monospace'),
        grid: v('--border-subtle', '#222222'),
        playhead: v('--color-warning', '#ffb74d'),
        text: v('--text-muted', '#8a8a8a'),
    };
}

export interface KeyframesDrawState {
    /** Every lane's keyframes; `lane` is the edited one. */
    lanes: KeyframeView[][];
    lane: number;
    /** The last keyframe curves across the loop into the first. */
    wrap: boolean;
    /** The edited lane's curve handles. */
    handles: CurveHandle[];
    /** `index:kind` of the hovered or dragged handle. */
    activeHandle: string | null;
    grid: number;
    selected: number | null;
    hovered: number | null;
    playhead: number | null;
    output: number | null;
}

function drawGrid(
    ctx: CanvasRenderingContext2D,
    g: KeyframesGeometry,
    grid: number,
    colors: KeyframesColors,
): void {
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.grid;
    ctx.beginPath();
    const divisions = grid > 0 ? grid : 4;
    for (let i = 0; i <= divisions; i++) {
        const x = Math.round(positionToX(g, i / divisions)) + 0.5;
        ctx.moveTo(x, g.top);
        ctx.lineTo(x, g.bottom);
    }
    // A line every volt, or every few once the view stretches far.
    const step = Math.max(1, Math.ceil((g.maxVolts - g.minVolts) / 20));
    for (
        let v = Math.ceil(g.minVolts / step) * step;
        v <= g.maxVolts;
        v += step
    ) {
        const y = Math.round(voltsToY(g, v)) + 0.5;
        ctx.moveTo(g.left, y);
        ctx.lineTo(g.right, y);
    }
    ctx.stroke();

    ctx.strokeStyle = colors.text;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    const zero = Math.round(voltsToY(g, 0)) + 0.5;
    ctx.moveTo(g.left, zero);
    ctx.lineTo(g.right, zero);
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.fillStyle = colors.text;
    ctx.font = `10px ${colors.font}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const labels = new Set([g.maxVolts, MAX_VOLTS, 0, MIN_VOLTS, g.minVolts]);
    for (const v of labels) {
        ctx.fillText(`${v}`, g.left - 6, voltsToY(g, v));
    }

    // Keyframes stay within -5..5; only curve handles reach the bands past it.
    ctx.fillStyle = colors.text;
    ctx.globalAlpha = 0.06;
    const top = voltsToY(g, MAX_VOLTS);
    const bottom = voltsToY(g, MIN_VOLTS);
    ctx.fillRect(g.left, g.top, g.right - g.left, top - g.top);
    ctx.fillRect(g.left, bottom, g.right - g.left, g.bottom - bottom);
    ctx.globalAlpha = 1;
}

function drawCurve(
    ctx: CanvasRenderingContext2D,
    g: KeyframesGeometry,
    points: KeyframeView[],
    wrap: boolean,
): void {
    if (points.length === 0) {
        return;
    }
    ctx.beginPath();
    for (let x = Math.floor(g.left); x <= Math.ceil(g.right); x++) {
        const y = voltsToY(g, valueAt(points, xToPosition(g, x), wrap));
        if (x === Math.floor(g.left)) {
            ctx.moveTo(x, y);
        } else {
            ctx.lineTo(x, y);
        }
    }
    ctx.stroke();
}

const HANDLE_SIZE = 3.5;

export function handleKey(h: Pick<CurveHandle, 'index' | 'kind'>): string {
    return `${h.index}:${h.kind}`;
}

/** Hollow handles: a circle for a bend, squares on stalks for control
 *  points. */
function drawHandles(
    ctx: CanvasRenderingContext2D,
    state: KeyframesDrawState,
    colors: KeyframesColors,
): void {
    ctx.strokeStyle = colors.curve;
    for (const h of state.handles) {
        const size =
            handleKey(h) === state.activeHandle
                ? HANDLE_SIZE + 1.5
                : HANDLE_SIZE;
        ctx.lineWidth = 1;
        ctx.globalAlpha = 0.5;
        for (const anchor of h.anchors) {
            ctx.beginPath();
            ctx.moveTo(anchor.x, anchor.y);
            ctx.lineTo(h.x, h.y);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (h.kind === 'bend') {
            ctx.arc(h.x, h.y, size, 0, Math.PI * 2);
        } else {
            ctx.rect(h.x - size, h.y - size, size * 2, size * 2);
        }
        // Clear the curve inside so the handle reads as hollow.
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fill();
        ctx.restore();
        ctx.stroke();
    }
}

function drawPoints(
    ctx: CanvasRenderingContext2D,
    g: KeyframesGeometry,
    state: KeyframesDrawState,
    colors: KeyframesColors,
): void {
    const points = state.lanes[state.lane] ?? [];
    points.forEach((p, i) => {
        const x = positionToX(g, p.position);
        const y = voltsToY(g, p.value);
        const active = i === state.selected || i === state.hovered;
        const color = p.driven ? colors.accent : colors.curve;
        ctx.beginPath();
        ctx.arc(
            x,
            y,
            active ? POINT_RADIUS + 1.5 : POINT_RADIUS,
            0,
            Math.PI * 2,
        );
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        // An evenly spaced keyframe is a ring: its position follows its
        // neighbours.
        if (p.timed) {
            ctx.fill();
        } else {
            ctx.stroke();
        }
        if (i === state.selected) {
            ctx.beginPath();
            ctx.arc(x, y, POINT_RADIUS + 4, 0, Math.PI * 2);
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    });
}

export function drawKeyframes(
    canvas: HTMLCanvasElement,
    g: KeyframesGeometry,
    state: KeyframesDrawState,
    colors: KeyframesColors,
): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }
    const dpr = canvas.width / Math.max(1, g.width);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.width, g.height);
    drawGrid(ctx, g, state.grid, colors);

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = colors.curve;
    ctx.globalAlpha = 0.25;
    state.lanes.forEach((points, l) => {
        if (l !== state.lane) {
            drawCurve(ctx, g, points, state.wrap);
        }
    });
    ctx.globalAlpha = 1;
    drawCurve(ctx, g, state.lanes[state.lane] ?? [], state.wrap);

    if (state.playhead !== null) {
        const x = Math.round(positionToX(g, state.playhead)) + 0.5;
        ctx.strokeStyle = colors.playhead;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, g.top);
        ctx.lineTo(x, g.bottom);
        ctx.stroke();
        if (state.output !== null) {
            ctx.fillStyle = colors.playhead;
            ctx.beginPath();
            ctx.arc(x, voltsToY(g, state.output), 3, 0, Math.PI * 2);
            ctx.fill();
        }
    }
    drawHandles(ctx, state, colors);
    drawPoints(ctx, g, state, colors);
}
