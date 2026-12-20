import type { ArrangedCue, Launch, TimelineCue } from '../songPlan';
import { SAME_BAR as SAME } from '../songTimeMap';
import type { SongTimeMap } from '../songTimeMap';
import type { SongTimeline } from '../songTimeline';

export const refOf = ({ ref }: TimelineCue) => ref as string;

/** The arrangement's cue at song bar `bar`, through `time`. */
export function arrangedAt(
    bar: number,
    cues: readonly ArrangedCue[],
    time: SongTimeMap,
): ArrangedCue | null {
    const { arranged, before } = time.standing(bar);
    const limit = before ? arranged - 2 * SAME : arranged;
    let low = 0;
    let high = cues.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (cues[mid].at <= limit + SAME) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return cues[low - 1] ?? null;
}

/** What plays at `bar` while song and arrangement bars agree. */
export function unmappedAt(
    bar: number,
    cues: readonly ArrangedCue[],
    launches: readonly Launch[],
): string | null {
    const newest = [...launches]
        .filter(({ at }) => at <= bar + SAME)
        .sort((a, b) => a.from - b.from)
        .at(-1);
    const cue = cues.filter(({ at }) => at <= bar + SAME).at(-1);
    if (newest && newest.bars !== null) {
        if (bar < newest.at + newest.bars - SAME) {
            return refOf(newest);
        }
    } else if (newest && (!cue || cue.at <= newest.at + SAME)) {
        return refOf(newest);
    }
    return cue ? refOf(cue) : null;
}

/**
 * What the song plays on each beat, given every cue and launch and how song
 * bars map to the arrangement's: the model the engine must follow. Every
 * change of the arrangement's cue falls on a beat, so a cue's start is the
 * first beat of the run of beats it plays on.
 */
export class Model {
    private readonly cues: (ArrangedCue | null)[] = [];
    private readonly starts: number[] = [];

    constructor(
        private readonly beatsPerBar: number,
        cues: readonly ArrangedCue[],
        private readonly launches: readonly Launch[],
        time: SongTimeMap,
        to: number,
    ) {
        for (
            let beat = -2 * beatsPerBar;
            beat <= to * beatsPerBar + 1;
            beat++
        ) {
            const cue = arrangedAt(beat / beatsPerBar, cues, time);
            const i = this.cues.push(cue) - 1;
            this.starts.push(
                i > 0 && this.cues[i - 1] === cue ? this.starts[i - 1] : beat,
            );
        }
    }

    at(bar: number): string | null {
        const newest = [...this.launches]
            .filter(({ at }) => at <= bar + SAME)
            .sort((a, b) => a.from - b.from)
            .at(-1);
        const i =
            Math.floor(bar * this.beatsPerBar + 1e-6) + 2 * this.beatsPerBar;
        const cue = this.cues[i];
        const start = this.starts[i] / this.beatsPerBar;
        if (newest && newest.bars !== null) {
            if (bar < newest.at + newest.bars - SAME) {
                return refOf(newest);
            }
        } else if (newest && (!cue || start <= newest.at + SAME)) {
            return refOf(newest);
        }
        return cue ? refOf(cue) : null;
    }
}

/**
 * Every launch of `timeline`'s plan, at the bar the plan plays it from, in
 * the order the plan made them, which breaks ties between launches made
 * for one moment.
 */
export const launchesOf = (timeline: SongTimeline) =>
    timeline.launchesFrom(-Infinity);

interface Entry {
    start: number;
    ref: string;
}

/**
 * The engine as the song drives it: each submission replaces every one
 * still waiting, and at any bar it plays the latest start at or before it.
 * A covering submission of what was submitted last changes nothing.
 */
export class EngineModel {
    entries: Entry[] = [];

    submit(position: number, entry: Entry, covering: boolean): void {
        if (covering && this.entries.at(-1)?.ref === entry.ref) {
            return;
        }
        this.entries = this.entries.filter(({ start }) => start <= position);
        this.entries.push(entry);
    }

    at(bar: number): string | null {
        let playing: Entry | null = null;
        for (const entry of this.entries) {
            if (entry.start <= bar + SAME) {
                playing = entry;
            }
        }
        return playing?.ref ?? null;
    }
}
