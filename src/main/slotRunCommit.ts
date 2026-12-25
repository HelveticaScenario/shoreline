import type { ApplyPatchError } from '@modular/core';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import { isBufferSwitch } from './bufferSwitch';
import type { ExecutedPatch, PatchExecution } from './dsl/patchExecution';
import {
    enginePlacer,
    isSameSource,
    type EnginePlacement,
    type EnginePlacer,
} from './enginePlacement';
import { executeResultOf } from './executeResult';
import { playedSource, type PatchSubmission } from './patchSubmission';
import { reportRunActivity } from './runActivity';
import { stampToSend, waitsForBar } from './patchUpdateRetry';
import { runError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';
import type { StartedRun } from './submittedRuns';

interface OffThreadPreparedPatch {
    errors: ApplyPatchError[];
    executed: ExecutedPatch;
    place: EnginePlacer;
    placement: EnginePlacement;
    updateId: number;
}

type PreparedSlotRun =
    | { kind: 'prepared'; data: OffThreadPreparedPatch }
    | {
          kind: 'failed';
          failed: Exclude<PatchExecution, { status: 'ok' }>;
      };

/** Runs an editor's patch and commits it to the engine. */
export function createSlotRunCommit(
    host: SlotRunHost,
    { execute }: SlotRunExecution,
    { noteRun, recordRun, submitExecution }: PatchSubmission,
) {
    const { appliedPatch, maxBaselineRetries, submittedRuns, synth } = host;

    /**
     * Starts the run of `request`, whose text was just read. The engine makes
     * every control edit from here on over the compiled patch, so a control
     * moved while the patch compiles keeps its new value.
     */
    const startSlotRun = (request: DslExecuteRequest): StartedRun =>
        submittedRuns.start(request, synth.beginPatchUpdate());

    /**
     * Place `executed`'s patch and prepare all Rust modules and `prepare_resources`
     * (FFT mipmaps, convolution spectra, resampled buffers) off the Electron
     * main thread via `synth.preparePatchAsync`, so scope polling and network
     * keepalives never freeze while queuing a patch update.
     */
    async function preparePatchOffThread(
        executed: ExecutedPatch,
        sourceId: string | undefined,
        stamp: number,
        signal: AbortSignal,
    ): Promise<OffThreadPreparedPatch> {
        const { patch, video } = executed.execution;
        const place = enginePlacer(host, patch, video, isSameSource(sourceId));
        reportRunActivity({ kind: 'preparing' });
        for (let attempt = 0; ; attempt++) {
            if (signal.aborted) {
                throw new Error('Cancelled');
            }
            const placement = place();
            const { errors, updateId } = await synth.preparePatchAsync(
                patch,
                stampToSend(
                    synth,
                    isBufferSwitch(placement.playingSourceId, sourceId),
                    stamp,
                ),
            );
            if (signal.aborted) {
                synth.discardPreparedPatch(updateId);
                throw new Error('Cancelled');
            }
            const staleAfterPrepare =
                synth.getTransportState().lastAppliedUpdateId !==
                placement.baselineUpdateId;
            if (
                errors.length === 0 &&
                staleAfterPrepare &&
                attempt < maxBaselineRetries
            ) {
                synth.discardPreparedPatch(updateId);
                continue;
            }
            return { errors, executed, place, placement, updateId };
        }
    }

    /** Executes the patch of a started run and prepares it in the engine. */
    async function prepareSlotRun(
        { request, stamp }: StartedRun,
        signal: AbortSignal,
    ): Promise<PreparedSlotRun> {
        const { editorSource, source, sourceId, uri } = request;
        const result = await execute({ editorSource, signal, source, uri });
        if (result.status !== 'ok') {
            return { failed: result, kind: 'failed' as const };
        }
        const data = await preparePatchOffThread(
            result,
            sourceId,
            stamp,
            signal,
        );
        return { data, kind: 'prepared' as const };
    }

    function commitPreparedRun(
        started: StartedRun,
        prepared: PreparedSlotRun,
    ): DSLExecuteResult {
        const { request } = started;
        if (prepared.kind === 'failed') {
            const { failed } = prepared;
            const rejected =
                failed.status === 'refused' ? failed.rejected : undefined;
            if (rejected) {
                return executeResultOf(rejected.execution, {
                    errors: [
                        {
                            errors: [...rejected.errors],
                            message: 'Validation failed',
                        },
                    ],
                    moduleIdRemap: {},
                    queued: false,
                });
            }
            throw runError(request.source, failed);
        }
        const { errors, executed, place, placement, updateId } = prepared.data;
        const { execution } = executed;
        const { moduleIdRemap } = placement;
        if (errors.length > 0) {
            return executeResultOf(execution, {
                errors,
                moduleIdRemap,
                queued: false,
                updateId,
            });
        }
        const resetClock = isBufferSwitch(
            placement.playingSourceId,
            request.sourceId,
        );
        const committed = synth.commitPreparedPatch(
            updateId,
            request.trigger,
            resetClock,
            request.atBar,
        );
        if (!committed) {
            // The engine stages one prepared patch, and another prepare took
            // its place: submit on the main thread instead.
            return submitExecution(started, executed, place);
        }
        appliedPatch.record(
            execution.patch,
            request.sourceId ?? null,
            updateId,
        );
        noteRun(request, execution, updateId, placement.placedVideo);
        recordRun(
            request,
            playedSource(started, resetClock),
            { executed, moduleIdRemap },
            updateId,
        );
        const queued = waitsForBar(
            request.trigger,
            resetClock,
            synth.getTransportState().linkEnabled,
        );
        return executeResultOf(execution, {
            errors: [],
            moduleIdRemap,
            queued,
            updateId,
        });
    }

    /** `result` with the engine's gates for its update's mixer tracks. */
    function withMixerGates(result: DSLExecuteResult): DSLExecuteResult {
        const gates =
            result.success && result.updateId !== undefined
                ? synth.mixerGates(result.updateId)
                : null;
        return gates ? { ...result, mixerGates: gates } : result;
    }

    return { commitPreparedRun, prepareSlotRun, startSlotRun, withMixerGates };
}
