import { bindingMatches, type SongMidiEvent } from '../../shared/song/songMidi';
import type { MainToSongMessage } from '../../song/protocol';
import type { Active } from './songActive';
import type { Arrangement } from './songArrangement';
import type { DeferredMidi } from './songPending';

/**
 * Hands `event` to the run that plays and to each of `catchingUp`, the runs
 * a reload started that may replace it, at its song bar, or at `bar()`, the
 * engine's bar now, when no engine stamped it: whichever run plays the
 * press then has its handlers run. A run catching up gets it whatever its
 * bindings, which may not have reached Main yet; the conductor calls only
 * the handlers it matches. `defer` keeps it for the runs still seeking,
 * which hear it once they land. Drops it while no song plays or before its
 * first bar, and for the run that plays when that failed or none of its
 * bindings match. Each run gets it at the arrangement bar it stamps the
 * song bar with, and the song bar beside it. A press a run gets joins the
 * song's presses.
 */
export function routeMidi(
    active: Active | null,
    catchingUp: readonly Arrangement[],
    defer: (midi: DeferredMidi) => void,
    event: SongMidiEvent,
    bar: () => number,
    post: (msg: MainToSongMessage) => void,
): void {
    if (!active || active.startBar === null) {
        return;
    }
    const song = (event.bar ?? bar()) - active.startBar;
    if (song < 0) {
        return;
    }
    defer({ event, song });
    const playing = active.run;
    const runs = [
        ...(playing.status !== 'error' &&
        playing.bindings.some((binding) => bindingMatches(binding, event))
            ? [playing]
            : []),
        ...catchingUp,
    ];
    if (runs.length === 0) {
        return;
    }
    hear(active, playing, { event, song }, post, runs);
}

/**
 * Run from Cursor's `run` landed: it hears the MIDI events `deferred` while
 * it sought, its presses starting the song's afresh.
 */
export function hearLanded(
    active: Active,
    run: Arrangement,
    deferred: readonly DeferredMidi[],
    post: (msg: MainToSongMessage) => void,
): void {
    active.presses = [];
    for (const midi of deferred) {
        hear(active, run, midi, post, [run]);
    }
}

/** Posts `midi` to each of `runs`, a press joining the song's presses as `recording` stamps it. */
function hear(
    active: Active,
    recording: Arrangement,
    { event, song }: DeferredMidi,
    post: (msg: MainToSongMessage) => void,
    runs: readonly Arrangement[],
): void {
    if (event.kind === 'press') {
        active.presses.push({ event, position: recording.stamp(song), song });
    }
    for (const run of runs) {
        post({
            event,
            position: run.stamp(song),
            runId: run.runId,
            song,
            type: 'midi',
        });
    }
}
