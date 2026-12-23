import type { PatchGraph } from '@modular/core';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { isBufferSwitch } from './bufferSwitch';
import type { SubmittedRun } from './committedSlots';
import type { DSLExecutionResult } from './dsl/executor';
import type { SlotSubprogramResult } from './dsl/slotExecutor';
import type { EnginePlacer } from './enginePlacement';
import { executeResultOf, type EngineOutcome } from './executeResult';
import { prepareRetry, stampToSend, waitsForBar } from './patchUpdateRetry';
import type { SlotRunHost } from './slotRunHost';
import { updateVideoShader } from './videoBridge';

/** Submitting a run's patch to the engine and noting what it now plays. */
export function createPatchSubmission(host: SlotRunHost) {
    const {
        appliedPatch,
        committedSlots,
        history,
        lspSupervisor,
        maxBaselineRetries,
        playedRuns,
        synth,
    } = host;

    /** Records that the engine took `run`, of `request`, as update `updateId`. */
    function recordRun(
        request: DslExecuteRequest,
        run: SubmittedRun,
        updateId: number,
    ): void {
        const { editorSource, filePath, senderId, source, sourceId } = request;
        history.noteSubmitted(updateId, {
            bufferText: editorSource ?? source,
            filePath,
            senderId,
            sourceId: sourceId ?? null,
        });
        committedSlots.record(sourceId, source, run, updateId);
        playedRuns.submitted();
    }

    /**
     * Sends the renderer and language server what `run` plays once the engine
     * took its patch as update `updateId`.
     */
    function noteRun(
        { uri, version }: DslExecuteRequest,
        run: DSLExecutionResult,
        updateId: number,
        placedVideo: CompiledVideoShader | null,
    ): void {
        updateVideoShader(placedVideo, updateId);
        if (uri !== undefined && version !== undefined) {
            lspSupervisor.updateRunRecords({
                mono: run.moduleChannels,
                outputs: run.outputResolutions,
                uri,
                version,
            });
        }
    }

    /**
     * Places `patch` and submits it. An update the engine applies while this
     * one is placed or in flight changes what is playing, so the placement is
     * redone against it.
     */
    function submitPlaced(
        patch: PatchGraph,
        place: EnginePlacer,
        { atBar, sourceId, trigger }: DslExecuteRequest,
        stamp: number,
    ): EngineOutcome & {
        updateId: number;
        placedVideo: CompiledVideoShader | null;
    } {
        for (let attempt = 0; ; attempt++) {
            const placement = place();
            if (
                synth.getTransportState().lastAppliedUpdateId !==
                    placement.baselineUpdateId &&
                attempt < maxBaselineRetries
            ) {
                continue;
            }
            // Switching playback to a different buffer (song) restarts the
            // transport from the top, applied atomically with the patch swap.
            const resetClock = isBufferSwitch(
                placement.playingSourceId,
                sourceId,
            );
            const { errors, updateId } = synth.updatePatch(
                patch,
                trigger,
                resetClock,
                stampToSend(synth, resetClock, stamp),
                atBar,
            );
            const outcome = {
                errors,
                moduleIdRemap: placement.moduleIdRemap,
                placedVideo: placement.placedVideo,
                queued: false,
                updateId,
            };
            if (errors.length > 0) {
                return outcome;
            }
            appliedPatch.record(patch, sourceId ?? null, updateId);

            // Another update applied while this one was sent: it, not the
            // baseline placed against, is what this update replaces. This
            // update's own application does not count.
            const after = synth.getTransportState();
            const applied = after.lastAppliedUpdateId;
            const waiting = waitsForBar(trigger, resetClock, after.linkEnabled);
            if (
                applied !== placement.baselineUpdateId &&
                applied !== updateId &&
                attempt < maxBaselineRetries
            ) {
                stamp = prepareRetry(synth, patch, waiting, stamp);
                continue;
            }
            return { ...outcome, queued: waiting };
        }
    }

    /** Submits `sub`'s patch on the main thread, placing it with `place`. */
    function submitExecution(
        request: DslExecuteRequest,
        stamp: number,
        sub: Extract<SlotSubprogramResult, { status: 'ok' }>,
        place: EnginePlacer,
    ): DSLExecuteResult {
        const run = sub.execution;
        const outcome = submitPlaced(run.patch, place, request, stamp);
        if (outcome.errors.length === 0) {
            noteRun(request, run, outcome.updateId, outcome.placedVideo);
            recordRun(
                request,
                { moduleIdRemap: outcome.moduleIdRemap, sub },
                outcome.updateId,
            );
        }
        return executeResultOf(run, outcome, sub);
    }

    return { noteRun, recordRun, submitExecution };
}

export type PatchSubmission = ReturnType<typeof createPatchSubmission>;
