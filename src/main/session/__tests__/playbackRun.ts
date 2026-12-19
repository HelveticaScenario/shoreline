import type { QueuedTrigger } from '@modular/core';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import type { HostPlaybackController } from '../hostPlayback';

type TempoMeta = { tempo: number; numerator: number; denominator: number };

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
    tempoMeta?: TempoMeta,
    targetSlotIds?: readonly string[],
    excludedClaimIds?: ReadonlySet<string>,
): Promise<SessionPlaybackCommand> {
    const prepared = playback.prepareRun(
        normalizedPath,
        source,
        targetSlotIds,
        excludedClaimIds,
    );
    const { runtimeErrors } = await playback.validatePrepared(
        normalizedPath,
        prepared,
    );
    return playback.finalizeRun(
        normalizedPath,
        trigger,
        senderId,
        tempoMeta,
        targetSlotIds,
        prepared,
        runtimeErrors,
    );
}

/** `runPlaybackValidated` for a controller whose bridge has no validator. */
export function runPlayback(
    playback: HostPlaybackController,
    normalizedPath: string,
    source: string,
    trigger: QueuedTrigger,
    senderId: string,
    tempoMeta?: TempoMeta,
    targetSlotIds?: readonly string[],
    excludedClaimIds?: ReadonlySet<string>,
): SessionPlaybackCommand {
    const prepared = playback.prepareRun(
        normalizedPath,
        source,
        targetSlotIds,
        excludedClaimIds,
    );
    return playback.finalizeRun(
        normalizedPath,
        trigger,
        senderId,
        tempoMeta,
        targetSlotIds,
        prepared,
    );
}
