/** Sizes the canvas's backing store to its CSS size at the device pixel ratio. */
export function fitCanvas(
    canvas: HTMLCanvasElement,
    cssWidth: number,
    cssHeight: number,
): void {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(cssWidth * dpr));
    const height = Math.floor(cssHeight * dpr);
    // Assigning a canvas dimension clears it, even to the value it holds.
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }
}

/** Where a graph's grid lines are, on its canvas. */
export interface GridLines {
    left: number;
    right: number;
    top: number;
    bottom: number;
    columns: readonly number[];
    rows: readonly number[];
    zeroY: number;
}

/** Draws a graph's grid and its zero line, and sets up to write its labels. */
export function drawGridLines(
    ctx: CanvasRenderingContext2D,
    { bottom, columns, left, right, rows, top, zeroY }: GridLines,
    colors: { font: string; grid: string; text: string },
): void {
    // A line one pixel wide is sharp between two pixels.
    const sharp = (at: number) => Math.round(at) + 0.5;
    const traceRow = (at: number) => {
        ctx.moveTo(left, sharp(at));
        ctx.lineTo(right, sharp(at));
    };
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.grid;
    ctx.beginPath();
    for (const column of columns) {
        ctx.moveTo(sharp(column), top);
        ctx.lineTo(sharp(column), bottom);
    }
    rows.forEach(traceRow);
    ctx.stroke();

    ctx.strokeStyle = colors.text;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    traceRow(zeroY);
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.fillStyle = colors.text;
    ctx.font = `10px ${colors.font}`;
}

/** A theme variable's value, or `fallback` when it is unset. */
export function readCssColor(
    style: CSSStyleDeclaration,
    name: string,
    fallback: string,
): string {
    return style.getPropertyValue(name).trim() || fallback;
}

/** Where a pointer event is on the canvas in `ref`. */
export function pointOn(
    ref: React.RefObject<HTMLCanvasElement | null>,
    { clientX, clientY }: { clientX: number; clientY: number },
): { x: number; y: number } {
    const { left, top } = ref.current!.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
}
