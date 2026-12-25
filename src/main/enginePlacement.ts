import type { PatchGraph, Synthesizer } from '@modular/core';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import type { AppliedPatchState } from './appliedPatchState';
import {
    reconcilePatchBySimilarity,
    type ReconcileOptions,
} from './patchSimilarityRemap';
import type { VideoTapSlots } from './videoTapSlots';

/** The app state placing a patch reads. */
export interface PlacementHost {
    appliedPatch: AppliedPatchState;
    remapOptions: ReconcileOptions;
    synth: Pick<Synthesizer, 'getTransportState'>;
    videoTapSlots: VideoTapSlots;
}

/** A patch reconciled against the playing one, its video taps placed. */
export interface EnginePlacement {
    /** The applied update the placement reconciled against. */
    baselineUpdateId: number;
    moduleIdRemap: Record<string, string>;
    placedVideo: CompiledVideoShader | null;
    /** The buffer id of the patch playing at `baselineUpdateId`. */
    playingSourceId: string | null;
    /** Whether the patch was reconciled against the playing one. */
    reconciled: boolean;
}

/** Places a patch afresh against whatever the engine is playing now. */
export type EnginePlacer = () => EnginePlacement;

/**
 * Places `patch` for the engine: reconciles it against the patch playing when
 * `sameSource` says that patch is of the same buffer, and moves its video taps
 * onto the playing patch's tap slots. Every call places from the tap numbers
 * the DSL gave, so placing again against a newer baseline never maps numbers
 * an earlier placement wrote.
 */
export function enginePlacer(
    { appliedPatch, remapOptions, synth, videoTapSlots }: PlacementHost,
    patch: PatchGraph,
    video: CompiledVideoShader | null,
    sameSource: (playingSourceId: string | null) => boolean,
): EnginePlacer {
    const dslSlots = patch.modules
        .filter((m) => m.moduleType === '_videoTap')
        .map((m) => [m, (m.params as { slot: number }).slot] as const);
    return () => {
        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const reconciled = sameSource(baseline.sourceId);
        const playing = reconciled ? baseline.patchGraph : null;
        remapOptions.debugLog?.(
            `[patch-remap] ${reconciled ? 'reconciling' : 'not reconciling'} against ${baseline.sourceId ?? 'nothing'}`,
        );

        patch.moduleIdRemaps = [];
        const { moduleIdRemap } = reconcilePatchBySimilarity(
            patch,
            playing,
            remapOptions,
        );
        // The engine keeps each remapped module's instance under its new id.
        patch.moduleIdRemaps = Object.entries(moduleIdRemap).map(
            ([from, to]) => ({ from, to }),
        );
        for (const [tap, slot] of dslSlots) {
            tap.params = { ...(tap.params as object), slot };
        }
        const placedVideo = videoTapSlots.assign(
            patch,
            video,
            playing,
            moduleIdRemap,
        );
        return {
            baselineUpdateId: transport.lastAppliedUpdateId,
            moduleIdRemap,
            placedVideo,
            playingSourceId: baseline.sourceId,
            reconciled,
        };
    };
}

/** Whether a run of `sourceId` reconciles against a patch of `playingSourceId`. */
export const isSameSource =
    (sourceId: string | undefined) =>
    (playingSourceId: string | null): boolean =>
        Boolean(sourceId) && playingSourceId === sourceId;
