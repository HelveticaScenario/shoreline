import type { ApplyPatchError } from '@modular/core';
import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import { isBufferSwitch } from './bufferSwitch';
import {
    executeSlotSubprograms,
    type SlotSubprogramResult,
} from './dsl/slotExecutor';
import type { SlotRegistry } from './dsl/slotRegistry';
import {
    enginePlacer,
    isSameSource,
    type EnginePlacement,
    type EnginePlacer,
} from './enginePlacement';
import { executeResultOf } from './executeResult';
import type { PatchSubmission } from './patchSubmission';
import { reportRunActivity } from './runActivity';
import { slotsRunError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';

interface OffThreadPreparedPatch {
    errors: ApplyPatchError[];
    place: EnginePlacer;
    placement: EnginePlacement;
    sub: Extract<SlotSubprogramResult, { status: 'ok' }>;
    updateId: number;
}

type PreparedSlotRun =
    | { kind: 'prepared'; data: OffThreadPreparedPatch }
    | {
          kind: 'non-ok';
          sub: Exclude<SlotSubprogramResult, { status: 'ok' }>;
      };

/** Runs an editor's patch slot by slot and commits it to the engine. */
export function createSlotRunCommit(
    host: SlotRunHost,
    {
        executeSlotsWithAssetPreload,
        executionOptions,
        lspSubprogramTranspiler,
    }: SlotRunExecution,
    { finishPreparedCommit, submitExecution }: PatchSubmission,
) {
    const { maxBaselineRetries, synth } = host;

    /**
     * Place `sub`'s patch and prepare all Rust modules and `prepare_resources`
     * (FFT mipmaps, convolution spectra, resampled buffers) off the Electron
     * main thread via `synth.preparePatchAsync`, so scope polling and network
     * keepalives never freeze while queuing a patch update.
     */
    async function preparePatchOffThread(
        sub: Extract<SlotSubprogramResult, { status: 'ok' }>,
        sourceId: string | undefined,
        stamp: number,
        signal: AbortSignal,
    ): Promise<OffThreadPreparedPatch> {
        const { patch, video } = sub.execution;
        const place = enginePlacer(host, patch, video, isSameSource(sourceId));
        reportRunActivity({ kind: 'preparing' });
        for (let attempt = 0; ; attempt++) {
            if (signal.aborted) {
                throw new Error('Cancelled');
            }
            const placement = place();
            const { errors, updateId } = await synth.preparePatchAsync(
                patch,
                stamp,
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
            return { errors, place, placement, sub, updateId };
        }
    }

    /** Executes `request`'s slots and prepares the merged patch in the engine. */
    async function prepareSlotRun(
        request: DslExecuteRequest,
        registry: SlotRegistry,
        stamp: number,
        signal: AbortSignal,
    ): Promise<PreparedSlotRun> {
        const { editorSource, source, sourceId, uri } = request;
        const sub = await executeSlotsWithAssetPreload(
            source,
            uri,
            signal,
            () =>
                executeSlotSubprograms(
                    source,
                    schemas,
                    registry,
                    lspSubprogramTranspiler(uri, signal),
                    {
                        ...executionOptions(),
                        autoCommit: false,
                        editorSource,
                        validatePatch: validatePatchGraph,
                    },
                ),
        );
        if (sub.status !== 'ok') {
            return { kind: 'non-ok' as const, sub };
        }
        if (request.audition && sub.partial) {
            // An audition plays its node whole: a slot that fails refuses it.
            const { diagnostics, diff, slotErrors, slotStatuses, tree } = sub;
            return {
                kind: 'non-ok' as const,
                sub: {
                    diagnostics,
                    diff,
                    slotErrors,
                    slotStatuses,
                    status: 'refused' as const,
                    tree,
                },
            };
        }
        const data = await preparePatchOffThread(sub, sourceId, stamp, signal);
        return { data, kind: 'prepared' as const };
    }

    function commitPreparedSlotSubprogram(
        request: DslExecuteRequest,
        stamp: number,
        prepared: PreparedSlotRun,
    ): DSLExecuteResult {
        if (prepared.kind === 'non-ok') {
            throw slotsRunError(request.source, prepared.sub);
        }
        const { errors, place, placement, sub, updateId } = prepared.data;
        const { execution } = sub;
        const { moduleIdRemap } = placement;
        if (errors.length > 0) {
            return executeResultOf(
                execution,
                { errors, moduleIdRemap, queued: false, updateId },
                sub,
            );
        }
        const resetClock = isBufferSwitch(
            placement.playingSourceId,
            request.sourceId,
        );
        const commit = synth.commitPreparedPatch(
            updateId,
            request.trigger,
            resetClock,
            request.atBar,
        );
        if (!commit) {
            // The engine stages one prepared patch, and another prepare took
            // its place: submit on the main thread instead.
            return submitExecution(request, stamp, sub, place);
        }
        return finishPreparedCommit(request, sub, {
            commit,
            placement,
            resetClock,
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

    return { commitPreparedSlotSubprogram, prepareSlotRun, withMixerGates };
}
