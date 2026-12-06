import type { ScopeBufferKey, ScopeStats } from '@modular/core';
import { scopeBufferKeyToString } from './oscilloscope';

/** One poll of the engine's scope buffers, by buffer key. */
export type ScopeFrames = Map<
    string,
    { key: ScopeBufferKey; data: Float32Array; stats: ScopeStats }
>;

/** Convert raw IPC tuples from `getScopes()` into a keyed `ScopeFrames` map. */
export function toScopeFrames(
    scopeData: ReadonlyArray<[ScopeBufferKey, Float32Array, ScopeStats]>,
): ScopeFrames {
    const frames: ScopeFrames = new Map();
    for (const [bufferKey, data, stats] of scopeData) {
        frames.set(scopeBufferKeyToString(bufferKey), {
            data,
            key: bufferKey,
            stats,
        });
    }
    return frames;
}

/** Where scope controls send frames to draw. */
export interface ScopeDrawTarget {
    draw(frames: ScopeFrames): void;
    /** Redraw the most recent frames, if any were drawn. */
    redrawLast(): void;
}
