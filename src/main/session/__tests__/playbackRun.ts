import type { QueuedTrigger } from '@modular/core';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import type { HostPlaybackController } from '../hostPlayback';

/**
 * Runs a patch through the same prepare → validate → finalize phases
 * `HostSession.requestPlaybackRun` drives, minus the peer barrier.
 */
export async function runPlaybackValidated(
    playback: HostPlaybackController,
    normalizedPath: string,
    source: string,
    trigger: QueuedTrigger,
    senderId: string,
): Promise<SessionPlaybackCommand> {
    const run = playback.expectRun(normalizedPath);
    run.plays(source);
    await playback.validateRun(run, source);
    return playback.finalizeRun(run, trigger, senderId);
}

/** `runPlaybackValidated` for a controller whose bridge has no validator. */
export function runPlayback(
    playback: HostPlaybackController,
    normalizedPath: string,
    source: string,
    trigger: QueuedTrigger,
    senderId: string,
): SessionPlaybackCommand {
    const run = playback.expectRun(normalizedPath);
    run.plays(source);
    return playback.finalizeRun(run, trigger, senderId);
}
