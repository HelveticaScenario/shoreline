import { DECIDE_AHEAD, DECIDE_GRACE, EMIT_AHEAD } from '../../song/protocol';

/**
 * How many bars ahead of where its playhead stands a run's conductor names
 * the next cue and decides a `loopUntil` pass.
 */
const CONDUCTOR_AHEAD = [EMIT_AHEAD, DECIDE_AHEAD - DECIDE_GRACE];

/**
 * Bars this close are the same bar: lengths add up in floating point, so a
 * launch's end and the cue that starts there may differ by a rounding error.
 */
export const SAME_BAR = 1e-9;

/** How far before a bar a reading is just before it, past a rounding error of it. */
export const JUST_BEFORE = 2 * SAME_BAR;

/**
 * From song bar `song` the arrangement stands at arrangement bar `arranged`
 * and moves at `rate` arrangement bars a song bar. Standing still, it holds
 * the cue playing just `'before'` its bar, or the one playing `'at'` it.
 */
export interface Breakpoint {
    song: number;
    arranged: number;
    rate: 0 | 1;
    holds?: 'before' | 'at';
}

/** A breakpoint a control asks for; `arranged` defaults to where the arrangement stands then. */
export type Control = Omit<Breakpoint, 'arranged'> & { arranged?: number };

/** Where the arrangement stands at a song bar. */
export interface Standing {
    arranged: number;
    /** It stands still just short of `arranged`, holding the cue before it. */
    before: boolean;
    /** It stands still. */
    held: boolean;
}

/** The breakpoint in force at a song bar, the first before any is, and the one after it. */
export interface Segments {
    now: Breakpoint;
    next: Breakpoint | null;
}

/**
 * How song time (engine bars since the song started) maps to arrangement
 * time (what the script sees: cue starts, `bar()`, press stamps): a run of
 * breakpoints, nondecreasing in both clocks, so arrangement time never runs
 * backwards but may jump ahead. Before its first breakpoint the
 * arrangement moves with the song; the first breakpoint stays for good.
 * A map that `begins` at its first breakpoint, as Run from Cursor starts
 * one, plays nothing of the arrangement before it.
 */
export class SongTimeMap {
    private points: Breakpoint[];

    constructor(
        points: readonly Breakpoint[] = [{ arranged: 0, rate: 1, song: 0 }],
        private beginning = false,
    ) {
        this.points = points.map((point) => ({ ...point }));
    }

    get breakpoints(): readonly Breakpoint[] {
        return this.points;
    }

    /** The song bar the arrangement begins at, or null when it plays from before its first breakpoint. */
    get begins(): number | null {
        return this.beginning ? this.points[0].song : null;
    }

    /** The arrangement bar the arrangement begins at, where Run from Cursor landed; null as for `begins`. */
    get landed(): number | null {
        return this.beginning ? this.points[0].arranged : null;
    }

    /** Starts the map afresh at `point`: the arrangement begins there. */
    restart(point: Breakpoint): void {
        this.points = [{ ...point }];
        this.beginning = true;
    }

    /** The breakpoint in force at `song` and the one after it. */
    segments(song: number): Segments {
        const index = Math.max(0, this.indexAt(song));
        return {
            next: this.points[index + 1] ?? null,
            now: this.points[index],
        };
    }

    /** Whether the arrangement stands still for good once the last breakpoint is reached. */
    get open(): boolean {
        return this.points.at(-1)!.rate === 0;
    }

    /** The arrangement bar at song bar `song`. */
    arranged(song: number): number {
        return this.standing(song).arranged;
    }

    standing(song: number): Standing {
        const index = this.indexAt(song);
        if (index < 0) {
            const first = this.points[0];
            return {
                arranged: first.arranged + (song - first.song),
                before: false,
                held: false,
            };
        }
        const point = this.points[index];
        if (point.rate === 0) {
            return {
                arranged: point.arranged,
                before: point.holds === 'before',
                held: true,
            };
        }
        return {
            arranged: point.arranged + Math.max(0, song - point.song),
            before: false,
            held: false,
        };
    }

    /**
     * The first song bar at which the arrangement stands at arrangement bar
     * `arranged` or past it; null when it never does.
     */
    reach(arranged: number): number | null {
        return this.first(arranged, false);
    }

    /**
     * The song bar from which a cue or a launch made for arrangement bar
     * `arranged` plays: where arrangement time reaches it, a hold `'before'`
     * it standing short of it; null while a hold keeps it waiting.
     */
    placed(arranged: number): number | null {
        return this.first(arranged, true);
    }

    /**
     * Drops every breakpoint after song bar `now`, those the song can still
     * change, but the first, then adds `control` unless it changes nothing;
     * one asked for before the first breakpoint applies from it. Its
     * arrangement bar never falls behind where the arrangement stands then.
     * Returns the song bar the map changed from, null when it did not.
     */
    control(now: number, asked: Control): number | null {
        const control = {
            ...asked,
            song: Math.max(asked.song, this.points[0].song),
        };
        const kept = this.points.filter(
            ({ song }, i) => i === 0 || song <= now,
        );
        const changed = this.points[kept.length]?.song ?? null;
        this.points = kept;
        const standing = this.standing(control.song);
        const arranged = Math.max(
            standing.arranged,
            control.arranged ?? standing.arranged,
        );
        const last = kept.at(-1)!;
        // A hold where the arrangement stands still already keeps the cue
        // that plays.
        const same =
            control.rate === 1
                ? last.rate === 1 &&
                  Math.abs(arranged - standing.arranged) <= SAME_BAR
                : last.rate === 0 &&
                  Math.abs(last.arranged - arranged) <= SAME_BAR &&
                  (control.holds === 'before' || last.holds === control.holds);
        if (same) {
            return changed;
        }
        this.points.push({
            arranged,
            rate: control.rate,
            song: control.song,
            ...(control.holds === undefined ? {} : { holds: control.holds }),
        });
        return Math.min(changed ?? Infinity, control.song);
    }

    /** The same map, for a reload's run, which a later control of either leaves alone. */
    carry(): SongTimeMap {
        return new SongTimeMap(this.points, this.beginning);
    }

    /**
     * Where a run's conductor stands at song bar `now`, having stood at
     * `last`: as far as names the cue, and decides the loop pass, that
     * arrangement time reaches as many bars on as the conductor looks
     * ahead for them, so it names and decides the cue a Step lands on in
     * time; never moving back. While the arrangement moves, that is where
     * it stands.
     */
    playhead(now: number, last: number): number {
        return Math.max(
            last,
            ...CONDUCTOR_AHEAD.map(
                (ahead) => this.arranged(now + ahead) - ahead,
            ),
        );
    }

    /** The first song bar at which the conductor's playhead reaches `position`; null when it never does. */
    playheadReaches(position: number): number | null {
        const bars = CONDUCTOR_AHEAD.flatMap((ahead) => {
            const song = this.reach(position + ahead);
            return song === null ? [] : [song - ahead];
        });
        return bars.length > 0 ? Math.min(...bars) : null;
    }

    /** The index of the breakpoint in force at `song`, -1 before the first. */
    private indexAt(song: number): number {
        return this.points.findLastIndex(
            (point) => point.song <= song + SAME_BAR,
        );
    }

    /** The first song bar the arrangement reaches `arranged`, `short` of a hold's bar when it holds `'before'`. */
    private first(arranged: number, short: boolean): number | null {
        const head = this.points[0];
        if (arranged < head.arranged - SAME_BAR) {
            return head.song + (arranged - head.arranged);
        }
        for (const [i, point] of this.points.entries()) {
            if (point.rate === 0) {
                const reached =
                    short && point.holds === 'before'
                        ? arranged < point.arranged - SAME_BAR
                        : arranged <= point.arranged + SAME_BAR;
                if (reached) {
                    return point.song;
                }
                continue;
            }
            if (arranged <= point.arranged + SAME_BAR) {
                return point.song;
            }
            const song = point.song + (arranged - point.arranged);
            if (song < (this.points[i + 1]?.song ?? Infinity) - SAME_BAR) {
                return song;
            }
        }
        return null;
    }
}
