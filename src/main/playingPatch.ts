import type { Synthesizer } from '@modular/core';
import type { PlayingPatch } from './session/sessionTypesInternal';
import type { SubmittedRuns } from './submittedRuns';

/**
 * Reads the patch the engine plays and where its transport stands, which a
 * session hosted while the engine plays adopts as its first run.
 */
export function createPlayingPatchReader(
    synth: Pick<Synthesizer, 'getTransportState' | 'isStopped'>,
    submittedRuns: SubmittedRuns,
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
        const played = submittedRuns.played(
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
            isChanging: submittedRuns
                .standing(
                    transport.lastAppliedUpdateId,
                    transport.lastCancelledUpdateId,
                )
                .some(({ waiting }) => waiting),
            numerator: transport.timeSigNumerator,
            tempo: transport.bpm,
        };
    };
}
