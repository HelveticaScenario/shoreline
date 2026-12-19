import type { Synthesizer } from '@modular/core';
import type { PlayingPatch } from './session/sessionTypesInternal';
import type { UpdateLedger } from './updateLedger';

/**
 * Reads the patch the engine plays and where its transport stands, which a
 * session hosted while the engine plays adopts as its first run.
 */
export function createPlayingPatchReader(
    synth: Pick<Synthesizer, 'getTransportState' | 'isStopped'>,
    ledger: Pick<UpdateLedger, 'played'>,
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
        const played = ledger.played();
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
