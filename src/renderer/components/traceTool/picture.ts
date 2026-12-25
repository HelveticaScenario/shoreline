import { mediaUrl } from '../../../shared/video/mediaUrl';
import { tokens } from '../../design';

/** A picture's pixels, four RGBA bytes each, row by row. */
interface Picture {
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

/** Releases a `<video>` element's decoder and media buffer. */
export function unloadVideo(video: HTMLVideoElement): void {
    video.removeAttribute('src');
    video.load();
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
        const cleanup = () => {
            video.removeEventListener('loadeddata', onLoad);
            video.removeEventListener('error', onError);
        };
        const onLoad = () => {
            cleanup();
            if (!Number.isFinite(video.duration) || video.duration <= 0) {
                unloadVideo(video);
                reject(new Error(`Cannot determine duration of ${path}`));
                return;
            }
            resolve(video);
        };
        const onError = () => {
            cleanup();
            unloadVideo(video);
            reject(new Error(`Cannot open ${path}`));
        };
        video.addEventListener('loadeddata', onLoad);
        video.addEventListener('error', onError);
        video.src = mediaUrl(path);
    });
}

/** The frame of `video` showing `seconds` in. */
export async function videoFrame(
    video: HTMLVideoElement,
    seconds: number,
    signal?: AbortSignal,
): Promise<ImageBitmap> {
    if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
    }
    const target = Number.isFinite(video.duration)
        ? Math.max(0, Math.min(seconds, video.duration))
        : Math.max(0, seconds);
    const needsSeek = Math.abs(video.currentTime - target) > 1e-4;
    if (needsSeek || video.seeking) {
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                video.removeEventListener('seeked', onSeeked);
                video.removeEventListener('error', onError);
                signal?.removeEventListener('abort', onAbort);
            };
            const onSeeked = () => {
                if (video.seeking) return;
                cleanup();
                resolve();
            };
            const onError = () => {
                cleanup();
                reject(new Error('Cannot read the video'));
            };
            const onAbort = () => {
                cleanup();
                reject(new DOMException('Aborted', 'AbortError'));
            };
            video.addEventListener('seeked', onSeeked);
            video.addEventListener('error', onError);
            signal?.addEventListener('abort', onAbort, { once: true });
            if (needsSeek) video.currentTime = target;
            if (!video.seeking) {
                cleanup();
                resolve();
            }
        });
    }
    if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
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
    context.fillStyle = tokens.color.text.white;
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
