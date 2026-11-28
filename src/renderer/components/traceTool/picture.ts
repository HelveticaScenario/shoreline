import { mediaUrl } from '../../../shared/video/mediaUrl';

/** A picture's pixels, four RGBA bytes each, row by row. */
export interface Picture {
    width: number;
    height: number;
    rgba: Uint8Array;
}

/**
 * Loads the workspace image at `path` for showing and tracing. It is read
 * through a blob, which is same-origin, so a canvas it is drawn on stays
 * readable.
 */
export async function loadImage(path: string): Promise<HTMLImageElement> {
    const response = await fetch(mediaUrl(path));
    if (!response.ok) throw new Error(`Cannot open ${path}`);
    const url = URL.createObjectURL(await response.blob());
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * The pixels of `image` shrunk so its longer side is at most `resolution`,
 * over white so transparent parts read as background, inverted when `invert`.
 */
export function picturePixels(
    image: HTMLImageElement,
    resolution: number,
    invert: boolean,
): Picture {
    const scale = Math.min(
        1,
        resolution / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas to read the picture with');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    if (invert) context.filter = 'invert(1)';
    context.drawImage(image, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    return {
        height,
        rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        width,
    };
}
