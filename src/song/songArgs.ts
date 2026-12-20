import type { CueRef } from './protocol';

/** Whether `ref` names what a cue or a launch plays. */
const isRef = (ref: unknown): ref is CueRef =>
    typeof ref === 'string' ||
    (typeof ref === 'object' &&
        ref !== null &&
        !Array.isArray(ref) &&
        Object.values(ref).every((name) => typeof name === 'string'));

/** Checks `ref`, what `fn` plays, and copies it out of the script's realm. */
export function checkRef(fn: 'cue' | 'queue', ref: unknown): CueRef {
    if (!isRef(ref)) {
        throw new TypeError(
            `${fn}() takes a scene name, a node id or a map of slots to them`,
        );
    }
    return typeof ref === 'string' ? ref : { ...ref };
}

/** `value[key]`, for a value thrown in the script's own realm too. */
export const fieldOf = (value: unknown, key: 'message' | 'stack'): unknown =>
    typeof value === 'object' && value !== null && key in value
        ? (value as Record<string, unknown>)[key]
        : undefined;

/** Whether `bars` is a whole number of beats, `beatsPerBar` to a bar. */
const onBeat = (bars: number, beatsPerBar: number): boolean => {
    const beats = bars * beatsPerBar;
    return Math.abs(beats - Math.round(beats)) < 1e-9;
};

/** Checks `bars`, an option of `fn`: a length above 0 in whole beats. */
export function checkBars(
    fn: string,
    bars: unknown,
    beatsPerBar: number,
): number {
    if (typeof bars !== 'number' || !(bars > 0) || !Number.isFinite(bars)) {
        throw new TypeError(`${fn}() takes { bars }, a number above 0`);
    }
    if (!onBeat(bars, beatsPerBar)) {
        throw new TypeError(
            `${fn}() takes { bars } in whole beats: a multiple of 1/${beatsPerBar} in ${beatsPerBar} beats to the bar`,
        );
    }
    return bars;
}

/** An error whose stack reaches past the song API's frames into the script. */
export function deepError(): Error {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 50;
    const error = new Error();
    Error.stackTraceLimit = limit;
    return error;
}

/** Checks `queue()`'s options: the bar or beat it launches on, and for how long. */
export function queueOptions(
    options: unknown,
    beatsPerBar: number,
): { on: 'nextBar' | 'nextBeat'; bars?: number } {
    const { bars, on } = (options ?? {}) as { bars?: unknown; on?: unknown };
    if (on !== 'nextBar' && on !== 'nextBeat') {
        throw new TypeError("queue() takes { on: 'nextBar' | 'nextBeat' }");
    }
    return bars === undefined
        ? { on }
        : { bars: checkBars('queue', bars, beatsPerBar), on };
}
