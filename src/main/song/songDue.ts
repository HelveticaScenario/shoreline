import type { TimelineCue } from './songPlan';

/** A cue to submit now, to start at song bar `start`. */
export interface DueCue {
    cue: TimelineCue;
    start: number;
    /**
     * A reload found the cue playing: it is submitted for the next bar only
     * when it differs from what plays.
     */
    covering: boolean;
    /**
     * The cue plays on past `start`, where the item that waits in the
     * engine no longer plays: it is submitted again as `source`, the patch
     * it was last submitted as, so it supersedes every slot of what waits;
     * composed afresh when that is unknown.
     */
    replacing?: { source: string | null };
}

/** A cue or launch decided so far. */
export interface Decided {
    item: TimelineCue;
    launch: boolean;
    /** From when it plays, as `current` reports it. */
    start: number;
    /** Its start in the plan. */
    planned: number;
    /** The patch it was submitted as, once composed. */
    source: string | null;
}

/** The cue or launch that plays, or plays next, from song bar `start`. */
export interface TimelineItem {
    cue: TimelineCue;
    start: number;
    launch: boolean;
}

export const itemOf = ({ item, launch, start }: Decided): TimelineItem => ({
    cue: item,
    launch,
    start,
});
