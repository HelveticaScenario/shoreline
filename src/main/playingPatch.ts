import type { Synthesizer } from '@modular/core';
import type { CommittedSlots } from './committedSlots';
import type { PlayingPatch } from './session/sessionTypesInternal';

/**
 * Reads the patch the engine plays and where its transport stands, which a
 * session hosted while the engine plays adopts as its first run.
 */
export function createPlayingPatchReader(
    synth: Pick<Synthesizer, 'getTransportState' | 'isStopped'>,
    committedSlots: CommittedSlots,
): () => PlayingPatch | null {
    return () => {
        if (synth.isStopped()) {
            return null;
        }
        const atMs = Date.now();
        const transport = synth.getTransportState();
        if (!transport.isPlaying) {
            return null;
        }
        const played = committedSlots.played(
            transport.lastAppliedUpdateId,
            transport.lastCancelledUpdateId,
        );
        if (!played) {
            return null;
        }
        return {
            ...played,
            atMs,
            bar: transport.bar + transport.barPhase,
            denominator: transport.timeSigDenominator,
            numerator: transport.timeSigNumerator,
            tempo: transport.bpm,
        };
    };
}
