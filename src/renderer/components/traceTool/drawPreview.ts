/**
 * Draws a traced drawing, `points` holding x then y fitted to ±1, as a scope
 * would: each segment's light spread along its length, so a long jump between
 * strokes is as faint as it looks on `$v.scopeXY`.
 *
 * `toCanvas` maps a ±1 point to canvas pixels.
 */
export function drawTrace(
    context: CanvasRenderingContext2D,
    points: Float32Array,
    toCanvas: (x: number, y: number) => [number, number],
    colour: string,
): void {
    const count = points.length / 2;
    if (count < 2) return;
    const at = (i: number) => {
        const k = (i % count) * 2;
        return toCanvas(points[k], points[k + 1]);
    };
    let total = 0;
    for (let i = 0; i < count; i++) {
        const [ax, ay] = at(i);
        const [bx, by] = at(i + 1);
        total += Math.hypot(bx - ax, by - ay);
    }
    const step = total / count;

    context.save();
    context.strokeStyle = colour;
    context.lineWidth = 1.5;
    context.lineCap = 'round';
    for (let i = 0; i < count; i++) {
        const [ax, ay] = at(i);
        const [bx, by] = at(i + 1);
        const length = Math.hypot(bx - ax, by - ay);
        context.globalAlpha = length > step ? step / length : 1;
        context.beginPath();
        context.moveTo(ax, ay);
        context.lineTo(bx, by);
        context.stroke();
    }
    context.restore();
}

/**
 * Sizes `canvas`'s backing store to its displayed size at the screen's pixel
 * ratio and returns a context drawing in CSS pixels (cleared) along with its
 * CSS dimensions.
 */
export function prepareCanvas(canvas: HTMLCanvasElement): {
    context: CanvasRenderingContext2D;
    width: number;
    height: number;
} | null {
    const ratio = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    return { context, height, width };
}

/**
 * Calls `show` with each frame index in turn at `fps`, looping over `count`
 * frames, until the returned function stops it.
 */
export function playFrames(
    count: number,
    fps: number,
    show: (frame: number) => void,
): () => void {
    if (count <= 0) return () => {};
    if (count === 1) {
        show(0);
        return () => {};
    }
    let started: number | null = null;
    let shown = -1;
    let request = 0;
    const tick = (now: number) => {
        if (started === null) started = now;
        const elapsed = Math.max(0, now - started);
        const frame = Math.floor((elapsed / 1000) * fps) % count;
        if (frame !== shown) {
            shown = frame;
            show(frame);
        }
        request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
}
