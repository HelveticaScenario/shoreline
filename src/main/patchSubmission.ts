import type { PatchCommit, PatchGraph } from '@modular/core';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { isBufferSwitch } from './bufferSwitch';
import type { DSLExecutionResult } from './dsl/executor';
import type { SlotSubprogramResult } from './dsl/slotExecutor';
import type { SlotMergePlan } from './dsl/slotRegistry';
import type { EnginePlacement, EnginePlacer } from './enginePlacement';
import { executeResultOf, type EngineOutcome } from './executeResult';
import { prepareRetry, waitsForBar } from './patchUpdateRetry';
import type { SlotRunHost } from './slotRunHost';
import { runOfPlan } from './updateLedger';
import { updateVideoShader } from './videoBridge';

/** Submitting a run's patch to the engine and noting what it now plays. */
export function createPatchSubmission(host: SlotRunHost) {
    const {
        history,
        ledger,
        lspSupervisor,
        maxBaselineRetries,
        returns,
        sessionCommits,
        synth,
    } = host;

    /**
     * Notes in the ledger and the patch history that the engine took `patch`,
     * planned by `plan`, as update `updateId`.
     */
    function recordCommit(
        request: DslExecuteRequest,
        plan: SlotMergePlan,
        patch: PatchGraph,
        updateId: number,
        commit: PatchCommit,
    ): void {
        const { audition, editorSource, filePath, song, source, sourceId } =
            request;
        history.noteSubmitted(updateId, {
            bufferText: editorSource ?? source,
            filePath,
            senderId: sessionCommits.senderOf(request.sessionSeq),
            sourceId: sourceId ?? null,
            ...(audition
                ? { plays: { id: audition.nodeId, src: source } }
                : {}),
            ...(song?.cue === undefined ? {} : { songCue: true }),
        });
        const run = runOfPlan(plan, source, sourceId, patch, updateId, commit);
        returns.noteSubmitted(updateId, request, run);
        ledger.record(run);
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
        request: DslExecuteRequest,
        plan: SlotMergePlan,
        stamp: number,
    ): EngineOutcome & { placedVideo: CompiledVideoShader | null } {
        const { atBar, sourceId, trigger } = request;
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
            const { commit, errors, updateId } = synth.updatePatch(
                patch,
                trigger,
                resetClock,
                stamp,
                atBar,
            );
            const outcome = {
                commit,
                errors,
                moduleIdRemap: placement.moduleIdRemap,
                placedVideo: placement.placedVideo,
                queued: false,
                updateId,
            };
            if (errors.length > 0 || !commit) {
                return outcome;
            }
            recordCommit(request, plan, patch, updateId, commit);

            // Another update applied while this one was sent: it, not the
            // baseline placed against, is what this update replaces. This
            // update's own application does not count.
            const after = synth.getTransportState();
            const applied = after.lastAppliedUpdateId;
            const waiting = waitsForBar(commit, resetClock, after.linkEnabled);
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
        const outcome = submitPlaced(
            run.patch,
            place,
            request,
            sub.plan,
            stamp,
        );
        if (outcome.commit) {
            noteRun(request, run, outcome.updateId, outcome.placedVideo);
        }
        return executeResultOf(run, outcome, sub);
    }

    /**
     * The result of `request` once the engine committed `sub`'s prepared patch
     * as update `updateId`, recorded in the ledger and noted.
     */
    function finishPreparedCommit(
        request: DslExecuteRequest,
        sub: Extract<SlotSubprogramResult, { status: 'ok' }>,
        {
            commit,
            placement,
            resetClock,
            updateId,
        }: {
            commit: PatchCommit;
            placement: Pick<EnginePlacement, 'moduleIdRemap' | 'placedVideo'>;
            resetClock: boolean;
            updateId: number;
        },
    ): DSLExecuteResult {
        const { execution } = sub;
        recordCommit(request, sub.plan, execution.patch, updateId, commit);
        noteRun(request, execution, updateId, placement.placedVideo);
        const queued = waitsForBar(
            commit,
            resetClock,
            synth.getTransportState().linkEnabled,
        );
        return executeResultOf(
            execution,
            {
                commit,
                errors: [],
                moduleIdRemap: placement.moduleIdRemap,
                queued,
                updateId,
            },
            sub,
        );
    }

    return { finishPreparedCommit, submitExecution };
}

export type PatchSubmission = ReturnType<typeof createPatchSubmission>;
