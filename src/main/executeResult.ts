import type { ApplyPatchError, Synthesizer } from '@modular/core';
import type { VuMeterDef } from '../shared/dsl/vuMeterTypes';
import type { DSLExecuteResult } from '../shared/ipcTypes';
import { VIDEO_MAIN_KEY, type VideoStripDef } from '../shared/video/videoMix';
import type { DSLExecutionResult } from './dsl/executor';

/** What the engine made of a run's patch. */
export interface EngineOutcome {
    errors: ApplyPatchError[];
    moduleIdRemap: Record<string, string>;
    queued: boolean;
    /** Absent when the patch never reached the engine. */
    updateId?: number;
}

/** The renderer's result of `run` and what the engine made of it. */
export function executeResultOf(
    run: DSLExecutionResult,
    outcome: EngineOutcome,
): DSLExecuteResult {
    return {
        appliedPatch: run.patch,
        buttons: run.buttons,
        callEndLines: run.callEndLines,
        eqPanels: run.eqPanels,
        errors: outcome.errors,
        interpolationResolutions: run.interpolationResolutions,
        keyframesPanels: run.keyframesPanels,
        moduleIdRemap: outcome.moduleIdRemap,
        pianorolls: run.pianorolls,
        queued: outcome.queued,
        sliders: run.sliders,
        sourceLocationMap: Object.fromEntries(run.sourceLocationMap),
        success: outcome.errors.length === 0,
        updateId: outcome.updateId,
        videoPreviews: run.videoPreviews,
        videoStrips: run.videoStrips,
    };
}

/** The engine's side of the mixers, of any update it plays or holds. */
export type MixerReader = Pick<Synthesizer, 'mixerGates' | 'mixerSpec'>;

/**
 * `result` with the mixers of its update as the engine holds them: every mute
 * and solo clicked since the patch compiled, every blend and level of a picture
 * moved since, and which tracks it lets be heard or shown.
 */
export function withMixerState(
    synth: MixerReader,
    result: DSLExecuteResult,
): DSLExecuteResult {
    const { appliedPatch, updateId, videoStrips } = result;
    const mixer =
        result.success && updateId !== undefined
            ? synth.mixerSpec(updateId)
            : null;
    if (updateId === undefined || mixer === null) {
        return result;
    }
    const { strips, video } = mixer;
    const sounds = new Map(
        strips.map(({ key, mute, solo }) => [key, { mute, solo }]),
    );
    const pictures = new Map<string, Partial<VideoStripDef>>(
        video?.strips.map(({ blend, key, levels, mute, solo }) => [
            key,
            { blend, levels, mute, solo },
        ]),
    );
    if (video) {
        const levels = { opacity: video.mainOpacity };
        pictures.set(VIDEO_MAIN_KEY, { levels });
    }
    return {
        ...result,
        appliedPatch: appliedPatch && {
            ...appliedPatch,
            vuMeters: ((appliedPatch.vuMeters ?? []) as VuMeterDef[]).map(
                (meter) => ({ ...meter, ...sounds.get(meter.key) }),
            ),
        },
        mixerGates: synth.mixerGates(updateId) ?? undefined,
        videoStrips: videoStrips?.map((strip) => ({
            ...strip,
            ...pictures.get(strip.key),
        })),
    };
}
