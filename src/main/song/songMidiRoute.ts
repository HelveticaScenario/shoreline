import { bindingMatches, type SongMidiEvent } from '../../shared/song/songMidi';
import type { MainToSongMessage } from '../../song/protocol';
import type { Active } from './songActive';
import type { Arrangement } from './songArrangement';

/**
 * Hands `event` to the run that plays and to each of `catchingUp`, the runs
 * a reload started that may replace it, at its song bar, or at `bar()`, the
 * engine's bar now, when no engine stamped it: whichever run plays the
 * press then has its handlers run. A run catching up gets it whatever its
 * bindings, which may not have reached Main yet; the conductor calls only
 * the handlers it matches. Drops it while no song plays or before its first
 * bar, and for the run that plays when that failed or none of its bindings
 * match. A press a run gets joins the song's presses.
 */
export function routeMidi(
    active: Active | null,
    catchingUp: readonly Arrangement[],
    event: SongMidiEvent,
    bar: () => number,
    post: (msg: MainToSongMessage) => void,
): void {
    if (!active || active.startBar === null) {
        return;
    }
    const position = (event.bar ?? bar()) - active.startBar;
    const playing = active.run;
    const runs = [
        ...(playing.status !== 'error' &&
        playing.bindings.some((binding) => bindingMatches(binding, event))
            ? [playing]
            : []),
        ...catchingUp,
    ];
    if (position < 0 || runs.length === 0) {
        return;
    }
    if (event.kind === 'press') {
        active.presses.push({ event, position });
    }
    for (const { runId } of runs) {
        post({ event, position, runId, type: 'midi' });
    }
}
