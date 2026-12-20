import { composeCue } from './composeCue';
import {
    baseOf,
    followStart,
    leadOf,
    positionOf,
    type Active,
    type SongPlayerHost,
} from './songActive';
import type { PlayheadReading } from './songLaunches';
import type { ClockReading } from './songClock';
import type { DueCue } from './songDue';

/** What following the transport and submitting cues needs of the player. */
export interface SongScheduler {
    host: SongPlayerHost;
    /** Whether `active` is the song that plays. */
    plays(active: Active): boolean;
    /** Ends the song at once, playing nothing new. */
    stopNow(): void;
    publish(): void;
}

/**
 * Follows the transport for the song `active` at `reading`: moves its run's
 * clock and submits the cues due. Returns the engine bar to wake at next.
 */
export function tickSong(
    scheduler: SongScheduler,
    active: Active,
    reading: ClockReading,
): number | null {
    const { host } = scheduler;
    followStart(active, reading);
    active.heard ||= reading.playing;
    if (active.heard && !reading.playing) {
        scheduler.stopNow();
        return null;
    }
    const position = positionOf(active, reading);
    const { run } = active;
    host.conductor.post({
        beatsPerBar: reading.beatsPerBar,
        position: run.playhead(position),
        runId: run.runId,
        type: 'clock',
    });
    for (const due of run.timeline.due(position, leadOf(host, reading))) {
        void submitCue(scheduler, active, due);
    }
    scheduler.publish();
    // The song's state shows where the arrangement stands still or moves.
    const turn = run.time.segments(position).next?.song ?? null;
    const wakes = [run.timeline.nextWake(position), turn].filter(
        (bar): bar is number => bar !== null && bar > position,
    );
    return wakes.length === 0 || active.startBar === null
        ? null
        : Math.min(...wakes) + active.startBar;
}

/**
 * Submits cue `due` as a run of the song's patch on its bar. The parts of
 * the cue that can't play hold what played before them; a cue that changes
 * nothing then submits nothing, unless it is the first, whose run starts
 * the song, or it replaces what waits. A cue `replacing` what waits plays
 * as it was submitted before, when known.
 */
export async function submitCue(
    scheduler: SongScheduler,
    active: Active,
    due: DueCue,
): Promise<void> {
    const { host } = scheduler;
    const { cue, start } = due;
    const { run } = active;
    const base = baseOf(host, active);
    const attached = active.ownership.attached();
    const known = due.replacing?.source ?? null;
    const { failures, source } =
        known === null
            ? composeCue(base, cue.ref, (name) => run.nodeText(name), attached)
            : { failures: [], source: known };
    if (known === null && failures.length > 0) {
        run.cueErrors.set(cue, failures.map(({ error }) => error).join('; '));
    } else if (known === null) {
        run.cueErrors.delete(cue);
    }
    run.timeline.composed(cue, source);
    const opening = active.startBar === null && active.latest === null;
    if (
        source === base &&
        !opening &&
        !due.replacing &&
        (due.covering || failures.length > 0)
    ) {
        scheduler.publish();
        return;
    }
    const result = await host.execute(
        {
            filePath: active.patchPath,
            song: { cue: cue.index, runId: run.runId },
            source,
            sourceId: host.sourceIdOf(active.patchPath),
            trigger: 'NextBar',
            ...(active.startBar === null
                ? {}
                : { atBar: active.startBar + start }),
        },
        attached,
    );
    if (!scheduler.plays(active) || result.cancelled) {
        return;
    }
    if (result.success) {
        active.latest = source;
    } else {
        run.cueErrors.set(
            cue,
            result.errorMessage ?? "The cue's patch was refused.",
        );
    }
    scheduler.publish();
}

/** Where the playhead of the song `active` stands at `reading`, and the lead a cue needs there. */
export function readPlayhead(
    host: SongPlayerHost,
    active: Active,
    reading: ClockReading,
): PlayheadReading {
    return {
        beatsPerBar: reading.beatsPerBar,
        lead: leadOf(host, reading),
        position: positionOf(active, reading),
    };
}
