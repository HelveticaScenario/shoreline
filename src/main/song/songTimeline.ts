import { DECIDE_AHEAD, DECIDE_GRACE, EMIT_AHEAD } from '../../song/protocol';
import {
    SAME_BAR,
    SongPlan,
    type ArrangedCue,
    type Launch,
    type Segment,
    type TimelineCue,
} from './songPlan';

export type { TimelineCue } from './songPlan';

/** A cue is submitted once the playhead is this many bars from its start. */
export const SUBMIT_AHEAD = 1;

/** A cue whose start is closer than this when submitted moves to the next bar. */
export const MIN_LEAD = 0.1;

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

/** A cue or launch decided so far. */
interface Decided {
    item: TimelineCue;
    /** Where it shows as starting: its own bar, unless it comes back after a launch. */
    at: number;
    /** From when it plays, as `current` reports it. */
    start: number;
    /** Its start in the plan. */
    planned: number;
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
    return target - position < lead - SAME_BAR
        ? nextWholeBar(position, lead)
        : target;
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
 * covering.
 */
export class SongTimeline {
    private readonly plan = new SongPlan();
    private decided: Decided[] = [];
    /** The plan start of the change decided last. */
    private planned = -Infinity;
    private lastStart: number | null = null;

    /** `reloading`: a reload made the timeline over a song that plays. */
    constructor(private reloading = false) {}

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
        const kept = this.decided.filter(
            ({ planned }) => planned < launch.at - SAME_BAR,
        );
        const replaces =
            this.lastStart !== null && launch.at <= this.lastStart + SAME_BAR;
        if (kept.length < this.decided.length || replaces) {
            this.decided = kept;
            this.planned = -Infinity;
            this.lastStart = null;
            for (const { planned, start } of kept) {
                this.planned = Math.max(this.planned, planned);
                this.lastStart = Math.max(this.lastStart ?? start, start);
            }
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
                at: next.resumes ? next.item.at : start,
                item: next.item,
                planned: next.start,
                start,
            });
            due.push({ covering: next.resumes, cue: next.item, start });
        }
        return due;
    }

    /** The cue or launch that plays at `position`, as decided so far. */
    current(position: number): { cue: TimelineCue; start: number } | null {
        let playing: Decided | null = null;
        for (const decided of this.decided) {
            if (
                decided.start <= position &&
                (!playing || decided.start >= playing.start)
            ) {
                playing = decided;
            }
        }
        return playing && { cue: playing.item, start: playing.at };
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
            const end = last.at + last.bars;
            bars.push(end - EMIT_AHEAD, end - DECIDE_AHEAD + DECIDE_GRACE);
        }
        const ahead = bars.filter((bar) => bar > position);
        return ahead.length > 0 ? Math.min(...ahead) : null;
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
                    at: segment.item.at,
                    item: segment.item,
                    planned: segment.start,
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
