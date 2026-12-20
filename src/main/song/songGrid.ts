import { SAME_BAR } from './songTimeMap';

/** A cue is submitted once the playhead is this many bars from its start. */
export const SUBMIT_AHEAD = 1;

/** A cue whose start is closer than this when submitted moves to the next bar. */
export const MIN_LEAD = 0.1;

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
