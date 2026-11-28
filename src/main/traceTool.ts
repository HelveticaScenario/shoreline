import {
    previewFrames,
    traceFrame,
    TraceSession,
    type FramesPreview,
    type TraceOptions,
    type TraceResult,
} from '@modular/core';

/**
 * The trace tool's open pictures, by id. The renderer opens one per picture
 * it shows and closes it with the tool, so a session's segmentation cache
 * lives only as long as the tool is open on that picture.
 */
const sessions = new Map<number, TraceSession>();
let nextId = 1;

export function openTraceSession(
    width: number,
    height: number,
    rgba: Uint8Array,
): number {
    const id = nextId++;
    sessions.set(id, new TraceSession(width, height, rgba));
    return id;
}

/**
 * Resolves to null when a later render of the same session starts, or when
 * the session has closed, as it does when the picture is reopened. A
 * superseded render is routine while sliders move, so it never reaches the
 * IPC error log.
 */
export async function renderTrace(
    id: number,
    options: TraceOptions,
): Promise<TraceResult | null> {
    const session = sessions.get(id);
    if (!session) return null;
    try {
        return await session.render(options);
    } catch (err) {
        if (err instanceof Error && err.message === 'cancelled') return null;
        throw err;
    }
}

export function closeTraceSession(id: number): void {
    sessions.get(id)?.cancel();
    sessions.delete(id);
}

/** Traces one picture once, such as one frame of a video. */
export function traceOnce(
    width: number,
    height: number,
    rgba: Uint8Array,
    options: TraceOptions,
): Promise<TraceResult> {
    return traceFrame(width, height, rgba, options);
}

/** Each of the first `frames` frames of `svg`, as `$svg` traces them. */
export function previewTrace(
    svg: string,
    frames: number,
): Promise<FramesPreview> {
    return previewFrames(svg, frames);
}
