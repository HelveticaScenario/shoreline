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

/** A theme variable's value, or `fallback` when it is unset. */
export function readCssColor(
    style: CSSStyleDeclaration,
    name: string,
    fallback: string,
): string {
    return style.getPropertyValue(name).trim() || fallback;
}
