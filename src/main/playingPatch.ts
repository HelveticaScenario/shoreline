import type { Synthesizer } from '@modular/core';
import type { AuditionReturns } from './audition/auditionReturns';
import type { PlayingPatch } from './session/sessionTypesInternal';
import type { UpdateLedger } from './updateLedger';

/**
 * Reads the patch the engine plays and where its transport stands, which a
 * session hosted while the engine plays adopts as its first run. A run still
 * waiting for its bar or beat is cancelled first: no session command carries
 * it, so it would land on the host alone. While `returns` holds a return
 * point, the patch carries it as the buffer's baseline, and the audition it
 * plays.
 */
export function createPlayingPatchReader(
    synth: Pick<
        Synthesizer,
        'cancelQueuedUpdate' | 'getTransportState' | 'isStopped'
    >,
    ledger: Pick<UpdateLedger, 'hasPending' | 'played'>,
    returns?: Pick<AuditionReturns, 'playingAudition' | 'returnPoint'>,
): () => PlayingPatch | null {
    return () => {
        if (synth.isStopped()) {
            return null;
        }
        ledger.played();
        if (ledger.hasPending()) {
            synth.cancelQueuedUpdate();
        }
        const atMs = Date.now();
        const transport = synth.getTransportState();
        if (!transport.isPlaying) {
            return null;
        }
        const played = ledger.played();
        if (!played) {
            return null;
        }
        const held = returns?.returnPoint() ?? null;
        const point = held?.point;
        const audition = returns?.playingAudition() ?? null;
        // A point another buffer holds is not this buffer's baseline.
        const baseline =
            point?.sourceId === played.sourceId
                ? { snapshots: point.snapshots, source: point.source }
                : held || audition
                  ? { snapshots: new Map(), source: '' }
                  : undefined;
        return {
            ...played,
            atMs,
            ...(audition ? { audition } : {}),
            bar: transport.bar + transport.barPhase,
            ...(baseline ? { baseline } : {}),
            denominator: transport.timeSigDenominator,
            numerator: transport.timeSigNumerator,
            tempo: transport.bpm,
        };
    };
}
