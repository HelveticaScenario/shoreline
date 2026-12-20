import type { CueRef } from '../../song/protocol';

/**
 * Bars this close are the same bar: lengths add up in floating point, so a
 * launch's end and the cue that starts there may differ by a rounding error.
 */
export const SAME_BAR = 1e-9;

/** A cue of the arrangement or a launch, in song bars. */
export interface TimelineCue {
    index: number;
    at: number;
    /** Null for a launch that plays until the arrangement's next cue. */
    bars: number | null;
    ref: CueRef;
    line: number;
}

/** A cue the arrangement named, which always has a length. */
export type ArrangedCue = TimelineCue & { bars: number };

/**
 * A scene `queue` launched, for the song's moment `from`, on one of `grid`
 * boundaries a bar: 1 for `nextBar`, the beats per bar for `nextBeat`.
 */
export type Launch = TimelineCue & { from: number; grid: number };

/** What plays at a bar: a cue of the arrangement, or a launch. */
export type Playing =
    { item: ArrangedCue; launch: false } | { item: Launch; launch: true };

/** `item` plays from `start`, where what plays changes. */
export type Segment = Playing & {
    start: number;
    /** An arrangement cue that comes back once a launch with `bars` ends. */
    resumes: boolean;
};

/**
 * What a song plays, bar by bar: its arrangement's cues, one after another,
 * and the launches `queue` made over them. At any bar the newest launch
 * that started by then rules, newest by the moment it was made for: one
 * with `bars` plays that long, hiding every cue that starts meanwhile, and
 * one without plays until the next cue that starts after it. A launch
 * claims its bar, so a cue starting on that bar yields to it. Anything else
 * plays the arrangement's cue.
 */
export class SongPlan {
    readonly cues: ArrangedCue[] = [];
    /**
     * By the moment each was made for, then by arrival: a later one
     * replaces an earlier one from its bar.
     */
    readonly launches: Launch[] = [];
    /** Whether `arrange()` named its last cue, which then plays on. */
    finished = false;

    /**
     * Adds `launch` after every launch made for its moment or before, or,
     * when it is `carried` over from another run, before those made for its
     * moment.
     */
    addLaunch(launch: Launch, carried = false): void {
        const after = this.launches.findLastIndex(({ from }) =>
            carried ? from < launch.from : from <= launch.from,
        );
        this.launches.splice(after + 1, 0, launch);
    }

    /**
     * Moves launch `item` to start at song bar `at`, keeping its place among
     * the launches. The plan holds the moved launch in its place, so `item`,
     * which another run's plan may share, never changes.
     */
    reschedule(item: Launch, at: number): void {
        const index = this.launches.indexOf(item);
        this.launches[index] = { ...item, at };
    }

    /**
     * What plays at song bar `bar`: null before anything does, undefined
     * when that waits on a cue the arrangement has not named yet.
     */
    at(bar: number): Playing | null | undefined {
        const launch = this.launches.findLast(({ at }) => at <= bar + SAME_BAR);
        if (
            launch &&
            launch.bars !== null &&
            bar < launch.at + launch.bars - SAME_BAR
        ) {
            return { item: launch, launch: true };
        }
        if (
            launch &&
            launch.bars === null &&
            Math.abs(launch.at - bar) <= SAME_BAR
        ) {
            return { item: launch, launch: true };
        }
        const last = this.cues.at(-1);
        const named = last ? last.at + last.bars : 0;
        if (!this.finished && bar >= named - SAME_BAR) {
            return undefined;
        }
        const cue = this.cueAt(bar);
        if (launch?.bars === null && (!cue || cue.at <= launch.at + SAME_BAR)) {
            return { item: launch, launch: true };
        }
        return cue ? { item: cue, launch: false } : null;
    }

    /**
     * Each change of what plays after song bar `from`, in order, up to the
     * first that waits on a cue the arrangement has not named yet.
     */
    after(from: number): Segment[] {
        const before = from === -Infinity ? null : this.at(from);
        if (before === undefined) {
            return [];
        }
        const bars = new Set<number>();
        for (let i = this.firstAfter(from); i < this.cues.length; i++) {
            bars.add(this.cues[i].at);
        }
        for (const { at, bars: length } of this.launches) {
            for (const bar of length === null ? [at] : [at, at + length]) {
                if (bar > from) {
                    bars.add(bar);
                }
            }
        }
        const segments: Segment[] = [];
        let playing = before?.item ?? null;
        let last = from;
        for (const bar of [...bars].sort((a, b) => a - b)) {
            if (bar - last <= SAME_BAR) {
                continue;
            }
            last = bar;
            const now = this.at(bar);
            if (now === undefined) {
                break;
            }
            if (now && now.item !== playing) {
                segments.push({
                    ...now,
                    resumes: !now.launch && now.item.at < bar - SAME_BAR,
                    start: bar,
                });
            }
            playing = now?.item ?? null;
        }
        return segments;
    }

    /** The arrangement's cue at `bar`, the last one starting at or before it. */
    private cueAt(bar: number): ArrangedCue | null {
        const index = this.firstAfter(bar) - 1;
        return index >= 0 ? this.cues[index] : null;
    }

    /** The index of the first cue starting after `bar`. */
    private firstAfter(bar: number): number {
        let low = 0;
        let high = this.cues.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (this.cues[mid].at <= bar + SAME_BAR) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        return low;
    }
}
