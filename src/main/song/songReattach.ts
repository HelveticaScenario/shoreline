import type { Active } from './songActive';
import { nextWholeBar } from './songGrid';
import { readPlayhead, submitCue, type SongScheduler } from './songSchedule';

/**
 * Gives slot `name` back to the song `active`, which plays its cue in it at
 * the next bar. The buffer's text of the slot joins the return point; when
 * that has nowhere to go, the slot stays detached.
 */
export async function reattachSlot(
    scheduler: SongScheduler,
    active: Active,
    name: string,
): Promise<void> {
    const { host } = scheduler;
    const playing = host.playing(active.patchPath);
    if (playing) {
        try {
            active.returnPoint.adopt(name, playing.source);
        } catch {
            return;
        }
    }
    active.ownership.reattach(name);
    scheduler.publish();
    const { lead, position } = readPlayhead(host, active, host.clock.now());
    const start = nextWholeBar(position, lead);
    const current = active.run.timeline.current(start);
    if (current) {
        await submitCue(scheduler, active, {
            covering: true,
            cue: current.cue,
            start,
        });
    }
}
