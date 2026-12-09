import electronAPI from '../../electronAPI';
import { clipFrameTimes, composeFrames, type ClipSettings } from './clip';
import { picturePixels, videoFrame } from './picture';
import { traceOptions, type TraceSettings } from './traceSettings';

/** A whole clip traced into one many-frame SVG. */
export interface TracedClip {
    svg: string;
    /** Each frame as `$svg` traces it, x then y fitted to ±1. */
    frames: Float32Array[];
    fps: number;
    seconds: number;
    slowestMs: number;
}

/**
 * Traces every frame `clip` samples from `video` with `settings`, one at a
 * time. Each frame's pen follows the route of the frame before it, so the
 * jumps between strokes stay put while the picture holds still. Resolves to
 * null when `cancelled` turns true between frames.
 */
export async function traceClip(
    video: HTMLVideoElement,
    clip: ClipSettings,
    settings: TraceSettings,
    onProgress: (done: number, total: number) => void,
    cancelled: () => boolean,
): Promise<TracedClip | null> {
    const times = clipFrameTimes(clip);
    const paths: string[] = [];
    const frames: Float32Array[] = [];
    let follow: number[] | undefined;
    let size = { height: 0, width: 0 };
    let slowestMs = 0;
    for (const [i, time] of times.entries()) {
        if (cancelled()) return null;
        const still = await videoFrame(video, time);
        let pixels;
        try {
            if (cancelled()) return null;
            pixels = picturePixels(still, settings.resolution, settings.invert);
        } finally {
            still.close();
        }
        size = { height: pixels.height, width: pixels.width };
        const traced = await electronAPI.trace.frame(
            pixels.width,
            pixels.height,
            pixels.rgba,
            { ...traceOptions(settings), follow },
        );
        if (cancelled()) return null;
        if (traced.entries.length > 0) follow = traced.entries;
        slowestMs = Math.max(slowestMs, traced.elapsedMs);
        paths.push(traced.pathData);
        // Every frame shares the same `viewBox="0 0 W H"`, so each frame's
        // preview points already match `$svg`'s reading of the composed file.
        frames.push(traced.points);
        onProgress(i + 1, times.length);
    }
    if (cancelled()) return null;
    const svg = composeFrames(paths, size.width, size.height, clip.fps);
    return {
        fps: clip.fps,
        frames,
        seconds: paths.length / clip.fps,
        slowestMs,
        svg,
    };
}
