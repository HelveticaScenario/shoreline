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
    editsOfOthers?: ReadonlySet<string>,
): Promise<SessionPlaybackCommand> {
    const prepared = playback.prepareRun(normalizedPath, source, editsOfOthers);
    await playback.validatePrepared(normalizedPath, prepared, source);
    return playback.finalizeRun(normalizedPath, trigger, senderId, prepared);
}

/** `runPlaybackValidated` for a controller whose bridge has no validator. */
export function runPlayback(
    playback: HostPlaybackController,
    normalizedPath: string,
    source: string,
    trigger: QueuedTrigger,
    senderId: string,
    editsOfOthers?: ReadonlySet<string>,
): SessionPlaybackCommand {
    const prepared = playback.prepareRun(normalizedPath, source, editsOfOthers);
    return playback.finalizeRun(normalizedPath, trigger, senderId, prepared);
}
