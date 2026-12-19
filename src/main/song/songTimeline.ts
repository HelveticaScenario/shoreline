import { EMIT_AHEAD, type CueRef } from '../../song/protocol';

/** A cue is submitted once the playhead is this many bars from its start. */
export const SUBMIT_AHEAD = 1;

/** A cue whose start is closer than this when submitted moves to the next bar. */
export const MIN_LEAD = 0.1;

/** A cue the song's run emitted, in song bars. */
export interface TimelineCue {
    index: number;
    at: number;
    /** Null for the cue `queue` jumped to, which plays until the song stops. */
    bars: number | null;
    ref: CueRef;
    line: number;
}

/** A cue to submit now, to start at song bar `start`. */
export interface DueCue {
    cue: TimelineCue;
    start: number;
    /**
     * A reload found the cue playing: it is submitted for the next bar only
     * when it differs from what plays.
     */
    covering: boolean;
}

/** The first whole bar at least `lead` bars after `position`. */
export function nextWholeBar(position: number, lead = MIN_LEAD): number {
    return Math.floor(position + lead) + 1;
}

/** Where a cue meant for `target` starts when submitted at `position`. */
export function startOf(
    target: number,
    position: number,
    lead = MIN_LEAD,
): number {
    return target - position < lead ? nextWholeBar(position, lead) : target;
}

/** The next beat boundary at least `lead` bars after `position`. */
export function nextBeat(
    position: number,
    beatsPerBar: number,
    lead = MIN_LEAD,
): number {
    const beats = Math.floor((position + lead) * beatsPerBar) + 1;
    return beats / beatsPerBar;
}

/**
 * The cues a song run emitted, and which to submit when. A cue is submitted
 * once the playhead is within `SUBMIT_AHEAD` of its start, never before the
 * previous cue's start, so one cue waits in the engine at a time; each is
 * submitted once. A timeline made at a reload skips the cues that started
 * too close to the playhead to submit and offers the one playing at the
 * first bar it can reach as covering.
 */
export class SongTimeline {
    private readonly cues: TimelineCue[] = [];
    /** The cues decided so far, with their starts; skipped ones are not. */
    private readonly decided: { cue: TimelineCue; start: number }[] = [];
    private next = 0;
    private lastStart: number | null = null;
    private ended = false;

    /** `reloading`: a reload made the timeline over a song that plays. */
    constructor(private reloading = false) {}

    add(cue: TimelineCue): void {
        if (!this.ended) {
            this.cues.push(cue);
        }
    }

    /** Plays `cue` after every cue so far, until the song stops. */
    jump(cue: TimelineCue): void {
        this.cues.push(cue);
        this.ended = true;
    }

    /**
     * The cues to submit at playhead `position`, in order; a cue is never
     * set to start less than `lead` bars ahead.
     */
    due(position: number, lead = MIN_LEAD): DueCue[] {
        const due: DueCue[] = [];
        while (this.next < this.cues.length) {
            const cue = this.cues[this.next];
            if (this.reloading && cue.at < position + lead) {
                this.next++;
                const ends = cue.bars === null ? Infinity : cue.at + cue.bars;
                const start = nextWholeBar(position, lead);
                if (ends > start) {
                    this.decided.push({ cue, start: cue.at });
                    this.lastStart = start;
                    due.push({ covering: true, cue, start });
                } else if (ends > position) {
                    this.decided.push({ cue, start: cue.at });
                }
                continue;
            }
            this.reloading = false;
            if (
                position < cue.at - SUBMIT_AHEAD ||
                (this.lastStart !== null && position < this.lastStart)
            ) {
                break;
            }
            this.next++;
            const start = startOf(cue.at, position, lead);
            this.decided.push({ cue, start });
            this.lastStart = start;
            due.push({ covering: false, cue, start });
        }
        return due;
    }

    /** The cue that plays at `position`, as decided so far. */
    current(position: number): { cue: TimelineCue; start: number } | null {
        return this.decided.findLast(({ start }) => start <= position) ?? null;
    }

    /**
     * The next song bar after `position` at which a cue is due, the run
     * names its next cue, or the cue playing changes; null when none is.
     */
    nextWake(position: number): number | null {
        const bars: number[] = this.decided.map(({ start }) => start);
        const waiting = this.cues[this.next];
        if (waiting) {
            bars.push(
                Math.max(
                    waiting.at - SUBMIT_AHEAD,
                    this.lastStart ?? -Infinity,
                ),
            );
        }
        const last = this.cues.at(-1);
        if (last?.bars != null && !this.ended) {
            bars.push(last.at + last.bars - EMIT_AHEAD);
        }
        const ahead = bars.filter((bar) => bar > position);
        return ahead.length > 0 ? Math.min(...ahead) : null;
    }
}
