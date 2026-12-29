import type { PatchGraph } from '@modular/core';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { isBufferSwitch } from './bufferSwitch';
import type { DSLExecutionResult } from './dsl/executor';
import type { ExecutedPatch } from './dsl/patchExecution';
import type { EnginePlacer } from './enginePlacement';
import { executeResultOf, type EngineOutcome } from './executeResult';
import { prepareRetry, stampToSend, waitsForBar } from './patchUpdateRetry';
import type { SlotRunHost } from './slotRunHost';
import type { StartedRun, SubmittedRun } from './submittedRuns';
import { updateVideoShader } from './videoBridge';

/**
 * The text the engine plays `started` as. It makes the control edits since
 * the run started over its patch, unless the run switches buffers.
 */
const playedSource = (
    { request, source }: StartedRun,
    switchesBuffer: boolean,
): string => (switchesBuffer ? request.source : source);

/** Submitting a run's patch to the engine and noting what it now plays. */
export function createPatchSubmission(host: SlotRunHost) {
    const {
        appliedPatch,
        history,
        lspSupervisor,
        maxBaselineRetries,
        playedRuns,
        submittedRuns,
        synth,
    } = host;

    /**
     * Records that the engine took `run`, started as `started` and sent as
     * `request`, as update `updateId`, which restarts the clock or not.
     * Returns the text it plays.
     */
    function recordRun(
        request: DslExecuteRequest,
        started: StartedRun,
        run: SubmittedRun,
        updateId: number,
        resetClock: boolean,
    ): string {
        const { atBar, filePath, senderId, sourceId, trigger } = request;
        const source = playedSource(started, resetClock);
        const held =
            atBar !== undefined ||
            waitsForBar(
                trigger,
                resetClock,
                synth.getTransportState().linkEnabled,
            );
        history.noteSubmitted(updateId, {
            filePath,
            senderId,
            sourceId: sourceId ?? null,
        });
        submittedRuns.record(sourceId, source, run, updateId, held);
        playedRuns.submitted();
        return source;
    }

    /**
     * Sends the renderer and language server what `run` plays once the engine
     * took its patch as update `updateId`. The engine says how the video
     * tracks mix, since it has made the clicks sent while the patch compiled.
     */
    function noteRun(
        { uri, version }: DslExecuteRequest,
        run: DSLExecutionResult,
        updateId: number,
        placedVideo: CompiledVideoShader | null,
    ): void {
        updateVideoShader(placedVideo, updateId, synth.videoMix(updateId));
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
        /** Whether it switches playback to another buffer. */
        resetClock: boolean;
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
            playedRuns.check();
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
                resetClock,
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
                stamp = prepareRetry(
                    synth,
                    patch,
                    updateId,
                    waiting || atBar !== undefined,
                    stamp,
                );
                continue;
            }
            return { ...outcome, queued: waiting };
        }
    }

    /**
     * Submits the patch of `started` on the main thread, placing it with
     * `place`.
     */
    function submitExecution(
        started: StartedRun,
        executed: ExecutedPatch,
        place: EnginePlacer,
    ): DSLExecuteResult {
        const { request, stamp } = started;
        const run = executed.execution;
        const outcome = submitPlaced(run.patch, place, request, stamp);
        if (outcome.errors.length === 0) {
            noteRun(request, run, outcome.updateId, outcome.placedVideo);
            recordRun(
                request,
                started,
                { executed, moduleIdRemap: outcome.moduleIdRemap },
                outcome.updateId,
                outcome.resetClock,
            );
        }
        return executeResultOf(run, outcome);
    }

    return { noteRun, recordRun, submitExecution };
}

export type PatchSubmission = ReturnType<typeof createPatchSubmission>;
