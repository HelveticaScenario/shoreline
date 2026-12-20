import type { QueuedTrigger } from '@modular/core';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import type { Active } from './songActive';
import type { Arrangement } from './songArrangement';
import { nextBeat, nextWholeBar } from './songGrid';
import { hearLanded } from './songMidiRoute';
import type { DeferredMidi } from './songPending';
import { readPlayhead, tickSong, type SongScheduler } from './songSchedule';
import { JUST_BEFORE, type Control } from './songTimeMap';

const LAST_CUE: SongStartRefusal = {
    message: 'The song has no cue after this one.',
};

const NOT_NAMED: SongStartRefusal = {
    message: 'The song has not named its next cue yet; step again.',
};

/**
 * Changes how the song's bars map to the arrangement's from the next bar,
 * or the next beat unless `trigger` is `NextBar`, past the lead: `ask`
 * gives the control for that bar, or null to change nothing. The run's
 * launches and decisions from the bar the map changed at are made again,
 * and the song ticks at once, submitting what the change makes due.
 */
function control(
    scheduler: SongScheduler,
    active: Active,
    trigger: QueuedTrigger,
    ask: (song: number) => Control | null,
): void {
    const { host } = scheduler;
    const here = readPlayhead(host, active, host.clock.now());
    const { beatsPerBar, lead, position } = here;
    const { run } = active;
    const bar =
        trigger === 'NextBar'
            ? nextWholeBar(position, lead)
            : nextBeat(position, beatsPerBar, lead);
    // The map applies a control asked for before its first breakpoint there.
    const asked = ask(Math.max(bar, run.time.breakpoints[0].song));
    // What is due within the lead was submitted already.
    const changed =
        asked === null ? null : run.time.control(position + lead, asked);
    if (changed === null) {
        return;
    }
    run.retime(changed, here);
    host.clock.run((now) => tickSong(scheduler, active, now));
}

/**
 * Stands the arrangement still from the next bar or beat, the cue that
 * plays then playing on; where nothing of the arrangement plays before
 * that bar, as before its first cue, it holds the cue starting there.
 * Never refused.
 */
export function holdSong(
    scheduler: SongScheduler,
    active: Active,
    trigger: QueuedTrigger,
): null {
    const { plan } = active.run.timeline;
    control(scheduler, active, trigger, (song) =>
        plan.arrangedAt(song - JUST_BEFORE) === null
            ? { arranged: plan.cues[0]?.at ?? 0, holds: 'at', rate: 0, song }
            : { holds: 'before', rate: 0, song },
    );
    return null;
}

/** Carries the arrangement on from where it stands, at the next bar or beat; never refused. */
export function resumeSong(
    scheduler: SongScheduler,
    active: Active,
    trigger: QueuedTrigger,
): null {
    control(scheduler, active, trigger, (song) => ({ rate: 1, song }));
    return null;
}

/**
 * Starts the cue after the one the arrangement plays at the next bar or
 * beat there, holding on it; before Run from Cursor lands, it holds on the
 * cue it lands on. Returns why it cannot: that cue is the arrangement's
 * last, or the run has not named the one after it yet.
 */
export function stepSong(
    scheduler: SongScheduler,
    active: Active,
    trigger: QueuedTrigger,
): SongStartRefusal | null {
    const { plan } = active.run.timeline;
    const { begins, landed } = plan.time;
    let refusal: SongStartRefusal | null = null;
    control(scheduler, active, trigger, (song) => {
        if (
            begins !== null &&
            landed !== null &&
            song <= begins &&
            !plan.time.standing(song).held
        ) {
            return { arranged: landed, holds: 'at', rate: 0, song };
        }
        const cue = plan.arrangedAt(song);
        if (cue === undefined) {
            refusal = NOT_NAMED;
            return null;
        }
        if (cue === null || (plan.finished && cue === plan.cues.at(-1))) {
            refusal = LAST_CUE;
            return null;
        }
        return { arranged: cue.at + cue.bars, holds: 'at', rate: 0, song };
    });
    return refusal;
}

/**
 * Run from Cursor's `run` reached its cue, which starts at arrangement bar
 * `at`: the run's arrangement begins there at the next bar, standing still
 * when `previous`, the song it replaces, stands still then. It hears none
 * of the presses the song heard before, only the MIDI `deferred` on its way.
 */
export function landSeek(
    scheduler: SongScheduler,
    active: Active,
    previous: Active | null,
    run: Arrangement,
    { at, deferred }: { at: number; deferred: readonly DeferredMidi[] },
): void {
    const { host } = scheduler;
    const here = readPlayhead(host, active, host.clock.now());
    const song = nextWholeBar(here.position, here.lead);
    run.land(song, at, previous?.run.time.standing(song).held ?? false, here);
    hearLanded(active, run, deferred, (msg) => host.conductor.post(msg));
}
