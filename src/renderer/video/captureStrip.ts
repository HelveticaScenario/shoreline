import {
    CAPTURE_KEY_RGB,
    CAPTURE_PATCH_HEIGHT,
    CAPTURE_PATCH_WIDTH,
    CAPTURE_STRIP_PATCHES,
} from '../../shared/video/captureKey';

/** The key color as CSS. */
export const CAPTURE_KEY_CSS = `rgb(${CAPTURE_KEY_RGB.map((c) => Math.round(c * 255)).join(', ')})`;

/**
 * Draws the calibration strip into the bottom-left corner of a `width` by
 * `height` frame, over whatever is there: each patch is the key with the
 * `backing` color laid over it at that patch's opacity, blended as the code's
 * backing is, so the receiver reads the same mixes the code makes.
 */
export function drawCaptureStrip(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    backing: string,
    codeOpacity: number,
): void {
    const opacity = {
        backing: 1,
        code: codeOpacity,
        half: 0.5,
        key: 0,
    } satisfies Record<(typeof CAPTURE_STRIP_PATCHES)[number], number>;
    const top = height - Math.round(height * CAPTURE_PATCH_HEIGHT);
    CAPTURE_STRIP_PATCHES.forEach((name, i) => {
        const left = Math.round(width * CAPTURE_PATCH_WIDTH * i);
        const right = Math.round(width * CAPTURE_PATCH_WIDTH * (i + 1));
        ctx.globalAlpha = 1;
        ctx.fillStyle = CAPTURE_KEY_CSS;
        ctx.fillRect(left, top, right - left, height - top);
        ctx.globalAlpha = opacity[name];
        ctx.fillStyle = backing;
        ctx.fillRect(left, top, right - left, height - top);
    });
    ctx.globalAlpha = 1;
}
