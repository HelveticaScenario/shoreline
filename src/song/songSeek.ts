import { SEEK_MAX_CUES } from './protocol';

/** What a seek reads of a run and does to it. */
export interface SeekRun {
    closed: () => boolean;
    /** The arrangement bar of the cue or launch the seek reached, or null before it did. */
    landed: () => number | null;
    /** How many cues the run emitted. */
    cues: () => number;
    /** The earliest playhead a pending await resolves at; null when none waits. */
    nextWait: () => number | null;
    /** Moves the run's playhead to `position`, resolving every await it reaches. */
    advance: (position: number) => void;
}

/**
 * Moves `run`'s playhead from await to await, in virtual time, until it
 * emits a cue on `line`, or `arrange()` queues a launch there. Returns why
 * it cannot: the script stops awaiting first, or emits more than
 * `maxCues` cues on the way; null once it reached the line or the run
 * ended, as one whose script threw does.
 */
export function seekLine(
    run: SeekRun,
    line: number,
    maxCues = SEEK_MAX_CUES,
): string | null {
    while (!run.closed() && run.landed() === null) {
        if (run.cues() > maxCues) {
            return `The song plays over ${maxCues} cues before line ${line}, so it never gets there.`;
        }
        const next = run.nextWait();
        if (next === null) {
            return `The song never plays a cue or queue on line ${line}.`;
        }
        run.advance(next);
    }
    return null;
}
