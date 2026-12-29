import { quoteAssetPath } from './traceSettings';

/** Frame rates a video can be sampled at, in frames a second. */
export const CLIP_FRAME_RATES = [6, 8, 12, 15, 24] as const;

/** Which part of a video is traced, and how often it is sampled. */
export interface ClipSettings {
    fps: number;
    /** Seconds into the video the clip starts. */
    start: number;
    /** Seconds into the video the clip ends. */
    end: number;
}

/** The times, in seconds into the video, of the frames a clip samples. */
export function clipFrameTimes(clip: ClipSettings): number[] {
    const length = Math.max(0, clip.end - clip.start);
    const count = Math.max(1, Math.floor(length * clip.fps + 1e-6));
    return Array.from({ length: count }, (_, i) => clip.start + i / clip.fps);
}

/**
 * A many-frame SVG for `$svg`: one top-level group per frame, in order, each
 * holding that frame's path data, and the frame rate on the root.
 */
export function composeFrames(
    paths: readonly string[],
    width: number,
    height: number,
    fps: number,
): string {
    const frames = paths
        .map((d) =>
            d === ''
                ? '<g/>'
                : `<g><path d="${d}" fill="none" stroke="black"/></g>`,
        )
        .join('\n');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" data-fps="${fps}">\n${frames}\n</svg>\n`;
}

/** A number to at most four significant figures, without trailing zeros. */
function short(value: number): string {
    return String(Number(value.toPrecision(4)));
}

/**
 * A patch that plays the many-frame SVG at workspace path `svgPath`, a clip
 * `seconds` long, at normal speed on a scope.
 */
export function tracedClipSnippet(svgPath: string, seconds: number): string {
    return [
        `const pen = $svg(${quoteAssetPath(svgPath)}, $ramp('20hz'), {`,
        `    frame: $ramp('${short(1 / seconds)}hz').range(0, ${short(seconds)}),`,
        '})',
        'beam: $v.scopeXY(pen)',
    ].join('\n');
}
