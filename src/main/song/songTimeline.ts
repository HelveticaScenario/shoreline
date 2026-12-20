import { DECIDE_AHEAD, DECIDE_GRACE, EMIT_AHEAD } from '../../song/protocol';
import {
    SongPlan,
    type ArrangedCue,
    type Launch,
    type Segment,
    type TimelineCue,
} from './songPlan';
import {
    MIN_LEAD,
    nextBeat,
    nextWholeBar,
    startOf,
    SUBMIT_AHEAD,
} from './songGrid';
import {
    itemOf,
    type Decided,
    type DueCue,
    type TimelineItem,
} from './songDue';
import { SAME_BAR, SongTimeMap } from './songTimeMap';

export type { TimelineCue } from './songPlan';

/**
 * The cues a song run emitted and the launches it made, and which to submit
 * when. Each change of what the plan plays is submitted once, in order: a
 * cue once the playhead is within `SUBMIT_AHEAD` of its start, a launch at
 * once, and neither before the one submitted last starts, so one waits in
 * the engine at a time. A cue that starts less than the lead after the one
 * before keeps its bar while that is ahead, so the arrangement's grid holds
 * after a launch or cue shorter than the lead; the engine plays a bar it
 * reaches late on its next beat. A launch the playhead caught up with moves
 * to its next bar or beat the lead reaches. A launch that starts before what
 * waits replaces it in the engine, so what waits is decided again after the
 * launch. A timeline made at a reload skips what started too close to the
 * playhead to submit and offers what plays at the first bar it can reach as
 * covering. When the plan changes from a bar on (`replan`), what was
 * decided for it is decided again, and an item that plays on where
 * something else waits is submitted again over it.
 */
export class SongTimeline {
    readonly plan: SongPlan;
    private decided: Decided[] = [];
    /** The plan start of the change decided last. */
    private planned = -Infinity;
    private lastStart: number | null = null;
    /** The bar `replan` undecided an item that waits in the engine from. */
    private replanned: number | null = null;

    /**
     * `reloading`: a reload made the timeline over a song that plays;
     * `time`: how song bars map to the arrangement's.
     */
    constructor(
        private reloading = false,
        time = new SongTimeMap(),
    ) {
        this.plan = new SongPlan(time);
    }

    add(cue: ArrangedCue): void {
        this.plan.cues.push(cue);
    }

    /** `arrange()` named its last cue, which plays on after it. */
    finish(): void {
        this.plan.finished = true;
    }

    /** Whether the timeline is still to take over the song a reload found playing. */
    get catchingUp(): boolean {
        return this.reloading;
    }

    /**
     * Plays `launch` from its bar, which is at least the lead ahead, unless
     * the timeline is catching up.
     */
    launch(launch: Launch): void {
        this.plan.addLaunch(launch);
        this.replan(launch.at);
    }

    /**
     * The plan changed from song bar `bar` on: every item decided for it
     * or later is decided again. When something waits in the engine for
     * that bar or later and the plan plays an item decided before there,
     * the next `due` submits that item again, `replacing` what waits.
     */
    replan(bar: number): void {
        const kept = this.decided.filter(
            ({ planned }) => planned < bar - SAME_BAR,
        );
        const dropped = this.decided.filter(
            (decided) => !kept.includes(decided),
        );
        // What the plan still plays as decided stays decided.
        const segments =
            dropped.length > 0
                ? this.plan.after(
                      Math.max(...kept.map(({ planned }) => planned)),
                  )
                : [];
        let same = 0;
        while (
            same < dropped.length &&
            segments[same]?.item === dropped[same].item &&
            Math.abs(segments[same].start - dropped[same].planned) <= SAME_BAR
        ) {
            kept.push(dropped[same++]);
        }
        const waiting = this.lastStart;
        const waits =
            waiting !== null &&
            bar <= waiting + SAME_BAR &&
            !kept.some(({ start }) => Math.abs(start - waiting) <= SAME_BAR);
        if (kept.length < this.decided.length || waits) {
            this.decided = kept;
            this.planned = -Infinity;
            this.lastStart = null;
            for (const { planned, start } of kept) {
                this.planned = Math.max(this.planned, planned);
                this.lastStart = Math.max(this.lastStart ?? start, start);
            }
            if (waits) {
                this.replanned = bar;
            }
        }
    }

    /** `cue`, decided last, was submitted as `source`. */
    composed(cue: TimelineCue, source: string): void {
        const decided = this.decided.findLast(({ item }) => item === cue);
        if (decided) {
            decided.source = source;
        }
    }

    /** Takes over the launches a reload carries from the run it replaces. */
    carry(launches: readonly Launch[]): void {
        // Each goes before those made for its moment, so the last goes first.
        for (const launch of [...launches].reverse()) {
            this.plan.addLaunch(launch, true);
        }
    }

    /**
     * The launches that can play at `position` or after: the newest that
     * started by then, which replaced every other that had, and every one
     * still to start.
     */
    launchesFrom(position: number): Launch[] {
        const started = this.plan.launches.findLast(
            ({ at }) => at <= position + SAME_BAR,
        );
        return this.plan.launches.filter(
            (launch) => launch === started || launch.at > position + SAME_BAR,
        );
    }

    /**
     * The cues and launches to submit at playhead `position`, in order;
     * none is set to start less than `lead` bars ahead, but a cue less than
     * the lead after the one before.
     */
    due(position: number, lead = MIN_LEAD): DueCue[] {
        const due: DueCue[] = [];
        if (this.reloading) {
            const covering = this.resume(position, lead);
            if (covering === undefined) {
                return due;
            }
            this.reloading = false;
            if (covering) {
                due.push(covering);
            }
        }
        const replacing = this.replacing(position, lead);
        if (replacing) {
            due.push(replacing);
        }
        while (true) {
            const next: Segment | undefined = this.plan.after(this.planned)[0];
            if (
                !next ||
                (this.lastStart !== null && position < this.lastStart) ||
                (!next.launch && position < next.start - SUBMIT_AHEAD)
            ) {
                break;
            }
            if (next.launch && next.start - position < lead - SAME_BAR) {
                // A launch the playhead caught up with plays from its next
                // bar or beat that the lead reaches.
                this.plan.reschedule(
                    next.item,
                    nextBeat(position, next.item.grid, lead),
                );
                continue;
            }
            // A cue less than the lead after the item before, which waited in
            // the engine, can never be submitted with the lead: it keeps its
            // bar while that is ahead.
            const cramped =
                this.lastStart !== null &&
                next.start - this.lastStart < lead - SAME_BAR &&
                next.start > position;
            const start = cramped
                ? next.start
                : startOf(next.start, position, lead);
            this.planned = next.start;
            this.lastStart = start;
            this.decided.push({
                item: next.item,
                launch: next.launch,
                planned: next.start,
                source: null,
                start,
            });
            due.push({ covering: next.resumes, cue: next.item, start });
        }
        return due;
    }

    /** The cue or launch that plays at `position`, as decided so far. */
    current(position: number): TimelineItem | null {
        let playing: Decided | null = null;
        for (const decided of this.decided) {
            if (
                decided.start <= position &&
                (!playing || decided.start >= playing.start)
            ) {
                playing = decided;
            }
        }
        return playing && itemOf(playing);
    }

    /**
     * The next item to play after what plays at `position`: the one that
     * waits in the engine, or else the next the plan names; null when the
     * plan names none yet.
     */
    upcoming(position: number): TimelineItem | null {
        const playing = this.current(position)?.cue;
        let next: Decided | null = null;
        for (const decided of this.decided) {
            if (
                decided.start > position &&
                decided.item !== playing &&
                (!next || decided.start < next.start)
            ) {
                next = decided;
            }
        }
        if (next) {
            return itemOf(next);
        }
        const segment = this.reloading
            ? undefined
            : this.plan.after(this.planned)[0];
        return segment
            ? {
                  cue: segment.item,
                  launch: segment.launch,
                  start: segment.start,
              }
            : null;
    }

    /**
     * The next song bar after `position` at which something is due, the run
     * names its next cue or decides a loop, or what plays changes; null when
     * none is.
     */
    nextWake(position: number): number | null {
        const bars = this.decided.map(({ start }) => start);
        const next = this.plan.after(this.planned)[0];
        if (next) {
            bars.push(
                Math.max(
                    next.launch ? -Infinity : next.start - SUBMIT_AHEAD,
                    this.lastStart ?? -Infinity,
                ),
            );
        }
        const last = this.plan.cues.at(-1);
        if (last && !this.plan.finished) {
            // The conductor names the next cue, or decides a loop, once its
            // playhead reaches these arrangement bars.
            const end = last.at + last.bars;
            for (const at of [
                end - EMIT_AHEAD,
                end - DECIDE_AHEAD + DECIDE_GRACE,
            ]) {
                const song = this.plan.time.playheadReaches(at);
                if (song !== null) {
                    bars.push(song);
                }
            }
        }
        const ahead = bars.filter((bar) => bar > position);
        return ahead.length > 0 ? Math.min(...ahead) : null;
    }

    /**
     * The item decided before the bar `replan` undecided what waits from,
     * when the plan plays it there: submitted again for that bar, or the
     * next the lead reaches. Waits while the plan does not know.
     */
    private replacing(position: number, lead: number): DueCue | null {
        const bar = this.replanned;
        const playing = bar === null ? null : this.plan.at(bar);
        if (bar === null || playing === undefined) {
            return null;
        }
        this.replanned = null;
        const prior =
            playing &&
            this.decided.findLast(({ item }) => item === playing.item);
        // An item still to start is what waits, and plays on past the bar.
        if (!prior || prior.start > position) {
            return null;
        }
        const start = startOf(bar, position, lead);
        this.planned = Math.max(this.planned, bar);
        this.lastStart = start;
        this.decided.push({ ...prior, planned: bar, start });
        return {
            covering: false,
            cue: prior.item,
            replacing: { source: prior.source },
            start,
        };
    }

    /**
     * Takes over a song that plays at `position`: what started too close to
     * submit is decided as it stands, and what plays at the first bar the
     * timeline reaches is returned as covering, null when nothing plays
     * then or it starts on that bar. Undefined until the run named it.
     */
    private resume(position: number, lead: number): DueCue | null | undefined {
        const first = nextWholeBar(position, lead);
        if (this.plan.at(first) === undefined) {
            return undefined;
        }
        const segments = this.plan.after(-Infinity);
        const past = segments.filter(({ start }) => start < position + lead);
        for (const [i, segment] of past.entries()) {
            if ((segments[i + 1]?.start ?? Infinity) > position) {
                this.decided.push({
                    item: segment.item,
                    launch: segment.launch,
                    planned: segment.start,
                    source: null,
                    start: segment.start,
                });
            }
        }
        const playing = past.at(-1);
        if (!playing) {
            return null;
        }
        this.planned = playing.start;
        if ((segments[past.length]?.start ?? Infinity) <= first) {
            // What the run before submitted for a bar still ahead waits in
            // the engine until then; nothing may replace it before.
            this.lastStart = playing.start > position ? playing.start : null;
            return null;
        }
        this.lastStart = first;
        return { covering: true, cue: playing.item, start: first };
    }
}
