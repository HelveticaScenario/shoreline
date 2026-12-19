import { composeCue } from './composeCue';
import {
    baseOf,
    followStart,
    leadOf,
    positionOf,
    type Active,
    type SongPlayerHost,
} from './songActive';
import type { ClockReading } from './songClock';
import type { DueCue } from './songTimeline';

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
        position,
        runId: run.runId,
        type: 'clock',
    });
    for (const due of run.timeline.due(position, leadOf(host, reading))) {
        void submitCue(scheduler, active, due);
    }
    scheduler.publish();
    const wake = run.timeline.nextWake(position);
    return wake === null || active.startBar === null
        ? null
        : wake + active.startBar;
}

/**
 * Submits cue `due` as a run of the song's patch on its bar. The parts of
 * the cue that can't play hold what played before them; a cue that changes
 * nothing then submits nothing, unless it is the first, whose run starts
 * the song.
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
    const { failures, source } = composeCue(
        base,
        cue.ref,
        (name) => run.nodeText(name),
        attached,
    );
    if (failures.length > 0) {
        run.cueErrors.set(
            cue.index,
            failures.map(({ error }) => error).join('; '),
        );
    } else {
        run.cueErrors.delete(cue.index);
    }
    const opening = active.startBar === null && active.latest === null;
    if (source === base && !opening && (due.covering || failures.length > 0)) {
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
            cue.index,
            result.errorMessage ?? "The cue's patch was refused.",
        );
    }
    scheduler.publish();
}

/** Where the song `active` stands at `reading`, and the lead a cue needs there. */
export function standing(
    host: SongPlayerHost,
    active: Active,
    reading: ClockReading,
): { position: number; beatsPerBar: number; lead: number } {
    return {
        beatsPerBar: reading.beatsPerBar,
        lead: leadOf(host, reading),
        position: positionOf(active, reading),
    };
}
