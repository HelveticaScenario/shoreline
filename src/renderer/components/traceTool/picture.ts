import { mediaUrl } from '../../../shared/video/mediaUrl';

/** A picture's pixels, four RGBA bytes each, row by row. */
export interface Picture {
    width: number;
    height: number;
    rgba: Uint8Array;
}

/** Loads the workspace image at `path` for showing and tracing. */
export async function loadImage(path: string): Promise<ImageBitmap> {
    const response = await fetch(mediaUrl(path));
    if (!response.ok) throw new Error(`Cannot open ${path}`);
    return createImageBitmap(await response.blob());
}

/**
 * Loads the workspace video at `path`, ready to seek. The media protocol
 * allows any origin, so frames drawn from it with `crossOrigin` set stay
 * readable.
 */
export function loadVideo(path: string): Promise<HTMLVideoElement> {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.preload = 'auto';
    return new Promise((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(video), {
            once: true,
        });
        video.addEventListener(
            'error',
            () => reject(new Error(`Cannot open ${path}`)),
            { once: true },
        );
        video.src = mediaUrl(path);
    });
}

/** The frame of `video` showing `seconds` in. */
export async function videoFrame(
    video: HTMLVideoElement,
    seconds: number,
): Promise<ImageBitmap> {
    if (video.currentTime !== seconds) {
        await new Promise<void>((resolve, reject) => {
            video.addEventListener('seeked', () => resolve(), { once: true });
            video.addEventListener(
                'error',
                () => reject(new Error('Cannot read the video')),
                { once: true },
            );
            video.currentTime = seconds;
        });
    }
    return createImageBitmap(video);
}

/**
 * The pixels of `still` shrunk so its longer side is at most `resolution`,
 * over white so transparent parts read as background, inverted when `invert`.
 */
export function picturePixels(
    still: ImageBitmap,
    resolution: number,
    invert: boolean,
): Picture {
    const scale = Math.min(1, resolution / Math.max(still.width, still.height));
    const width = Math.max(1, Math.round(still.width * scale));
    const height = Math.max(1, Math.round(still.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas to read the picture with');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    if (invert) context.filter = 'invert(1)';
    context.drawImage(still, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    return {
        height,
        rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        width,
    };
}
