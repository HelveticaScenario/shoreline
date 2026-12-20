import type { CueRef } from '../../song/protocol';
import { JUST_BEFORE, SAME_BAR, SongTimeMap } from './songTimeMap';

/** A cue of the arrangement, in arrangement bars, or a launch, in song bars. */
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
 * A scene `queue` launched, for the song bar `from` it was made for, on one
 * of `grid` boundaries a bar: 1 for `nextBar`, the beats per bar for
 * `nextBeat`.
 */
export type Launch = TimelineCue & {
    from: number;
    grid: number;
    /** For a launch `arrange()` made: the arrangement bar it was made for. */
    moment?: number;
};

/** What plays at a bar: a cue of the arrangement, or a launch. */
export type Playing =
    { item: ArrangedCue; launch: false } | { item: Launch; launch: true };

/** `item` plays from song bar `start`, where what plays changes. */
export type Segment = Playing & {
    start: number;
    /** An arrangement cue that comes back once a launch with `bars` ends. */
    resumes: boolean;
};

/**
 * What a song plays, bar by bar: its arrangement's cues, one after another
 * in arrangement time, which `time` maps song bars to, and the launches
 * `queue` made over them in song time. At any bar the newest launch that
 * started by then rules, newest by the moment it was made for: one with
 * `bars` plays that long, hiding every cue that starts meanwhile, and one
 * without plays until the next cue that starts after it. A launch claims
 * its bar, so a cue starting on that bar yields to it. Anything else plays
 * the arrangement's cue: while the arrangement moves, the one at its bar;
 * while it stands still, the one its hold names. A cue arrangement time
 * jumps over never plays, nor one before the bar its map begins at.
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

    constructor(readonly time = new SongTimeMap()) {}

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

    /** Takes out every launch `arrange()` made that starts at song bar `bar` or later. */
    withdraw(bar: number): Launch[] {
        const withdrawn = this.launches.filter(
            ({ at, moment }) => moment !== undefined && at >= bar - SAME_BAR,
        );
        for (const launch of withdrawn) {
            this.launches.splice(this.launches.indexOf(launch), 1);
        }
        return withdrawn;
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
        const cue = this.arrangedAt(bar);
        if (cue === undefined) {
            return undefined;
        }
        if (
            launch?.bars === null &&
            (!cue || this.startOf(cue) <= launch.at + SAME_BAR)
        ) {
            return { item: launch, launch: true };
        }
        return cue ? { item: cue, launch: false } : null;
    }

    /**
     * The arrangement's cue at song bar `bar`: null before its first or
     * before the bar its map begins at, undefined when that waits on a cue
     * it has not named yet.
     */
    arrangedAt(bar: number): ArrangedCue | null | undefined {
        const begins = this.time.begins;
        if (begins !== null && bar < begins - SAME_BAR) {
            return null;
        }
        const { arranged, before } = this.time.standing(bar);
        const last = this.cues.at(-1);
        const named = last ? last.at + last.bars : 0;
        const unknown = before
            ? arranged > named + SAME_BAR
            : arranged >= named - SAME_BAR;
        if (!this.finished && unknown) {
            return undefined;
        }
        return this.cueAt(before ? arranged - JUST_BEFORE : arranged);
    }

    /** The song bar from which arrangement cue `cue` plays. */
    startOf(cue: ArrangedCue): number {
        return this.time.placed(cue.at) ?? Infinity;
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
        const arranged = this.time.arranged(from) - JUST_BEFORE;
        for (let i = this.firstAfter(arranged); i < this.cues.length; i++) {
            const start = this.time.placed(this.cues[i].at);
            if (start === null) {
                break;
            }
            if (start > from) {
                bars.add(start);
            }
        }
        for (const { song } of this.time.breakpoints) {
            if (song > from) {
                bars.add(song);
            }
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
                    resumes:
                        !now.launch && this.startOf(now.item) < bar - SAME_BAR,
                    start: bar,
                });
            }
            playing = now?.item ?? null;
        }
        return segments;
    }

    /** The arrangement's cue at arrangement bar `arranged`, the last one starting at or before it. */
    private cueAt(arranged: number): ArrangedCue | null {
        const index = this.firstAfter(arranged) - 1;
        return index >= 0 ? this.cues[index] : null;
    }

    /** The index of the first cue starting after arrangement bar `arranged`. */
    private firstAfter(arranged: number): number {
        let low = 0;
        let high = this.cues.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (this.cues[mid].at <= arranged + SAME_BAR) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        return low;
    }
}
