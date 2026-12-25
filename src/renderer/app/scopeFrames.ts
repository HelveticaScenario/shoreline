import type {
    ScopeBufferKey,
    ScopeLane,
    ScopeMode,
    ScopeStats,
} from '@modular/core';

function formatTriggerSource(src?: ScopeLane): string {
    return src
        ? `:trigsrc=${src.moduleId}:${src.portName}:${src.lane}:${src.side ?? 0}`
        : '';
}

export const scopeBufferKeyToString = (key: ScopeBufferKey): string => {
    const trigger = key.triggerThreshold
        ? `${key.triggerThreshold[0]}:${key.triggerThreshold[1]}`
        : 'none';
    const div = key.timebaseDivision ? `:div=${key.timebaseDivision}` : '';
    const trigSrc = formatTriggerSource(key.triggerSource);
    const headless = key.headless ? ':headless' : '';
    return `:module:${key.moduleId}:${key.portName}:${key.lane}:${key.side ?? 0}:${key.msPerFrame}:${trigger}${div}${trigSrc}${headless}`;
};

export const scopeBufferKeyFromLane = (
    lane: ScopeLane,
    msPerFrame: number,
    triggerThreshold?: [number, ScopeMode],
    triggerSource?: ScopeLane,
    timebaseDivision?: string,
    headless?: boolean,
): string =>
    scopeBufferKeyToString({
        headless: headless ? true : undefined,
        lane: lane.lane,
        moduleId: lane.moduleId,
        msPerFrame,
        portName: lane.portName,
        side: lane.side,
        timebaseDivision,
        triggerSource,
        triggerThreshold,
    });

export interface ScopeFrameEntry {
    key: ScopeBufferKey;
    data: Float32Array;
    stats: ScopeStats;
}

/** One poll of the engine's scope buffers, by buffer key. */
export type ScopeFrames = Map<string, ScopeFrameEntry>;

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
