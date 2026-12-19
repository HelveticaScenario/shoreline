import type { ApplyPatchError } from '@modular/core';
import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { isBufferSwitch } from './bufferSwitch';
import { commitSlotRegistry } from './committedSlots';
import {
    executeSlotSubprograms,
    type SlotSubprogramResult,
} from './dsl/slotExecutor';
import type { SlotRegistry } from './dsl/slotRegistry';
import { reconcilePatchBySimilarity } from './patchSimilarityRemap';
import { waitsForBar } from './patchUpdateRetry';
import { slotsRunError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';
import { updateVideoShader } from './videoBridge';

interface OffThreadPreparedPatch {
    baselineUpdateId: number;
    errors: ApplyPatchError[];
    moduleIdRemap: Record<string, string>;
    placedVideo: CompiledVideoShader | null;
    resetClock: boolean;
    sub: Extract<SlotSubprogramResult, { status: 'ok' }>;
    updateId: number;
}

type PreparedSlotRun =
    | { kind: 'prepared'; data: OffThreadPreparedPatch }
    | { kind: 'non-ok'; sub: SlotSubprogramResult };

/** Runs an editor's patch slot by slot and commits it to the engine. */
export function createSlotRunCommit(
    host: SlotRunHost,
    { executeSlotsWithAssetPreload, lspSubprogramTranspiler }: SlotRunExecution,
) {
    const {
        appliedPatch,
        buildExecutionOptions,
        lspSupervisor,
        maxBaselineRetries,
        remapOptions,
        submitExecution,
        synth,
        videoTapSlots,
    } = host;

    /**
     * Reconcile `patch` and prepare all Rust modules and `prepare_resources`
     * (FFT mipmaps, convolution spectra, resampled buffers) off the Electron main
     * thread via `synth.preparePatchAsync` so scope polling and network keepalives
     * never freeze while queuing a patch update.
     */
    async function preparePatchOffThread(
        sub: Extract<SlotSubprogramResult, { status: 'ok' }>,
        sourceId: string | undefined,
        stamp: number,
        signal: AbortSignal,
    ): Promise<OffThreadPreparedPatch> {
        const { patch, video } = sub.execution;
        const dslSlots = patch.modules
            .filter((m) => m.moduleType === '_videoTap')
            .map((m) => [m, (m.params as { slot: number }).slot] as const);

        for (let attempt = 0; ; attempt++) {
            if (signal.aborted) {
                throw new Error('Cancelled');
            }
            const transport = synth.getTransportState();
            appliedPatch.resolve(transport.lastCancelledUpdateId);
            const baseline = appliedPatch.baseline(
                transport.lastAppliedUpdateId,
            );
            const lastAppliedSourceId = baseline.sourceId;
            const shouldReconcile =
                Boolean(sourceId) && lastAppliedSourceId === sourceId;
            const resetClock = isBufferSwitch(lastAppliedSourceId, sourceId);

            patch.moduleIdRemaps = [];
            const { moduleIdRemap } = reconcilePatchBySimilarity(
                patch,
                shouldReconcile ? baseline.patchGraph : null,
                remapOptions,
            );
            patch.moduleIdRemaps = Object.entries(moduleIdRemap).map(
                ([from, to]) => ({ from, to }),
            );
            for (const [tap, slot] of dslSlots) {
                tap.params = { ...(tap.params as object), slot };
            }
            const placedVideo = videoTapSlots.assign(
                patch,
                video,
                shouldReconcile ? baseline.patchGraph : null,
                moduleIdRemap,
            );

            const { errors, updateId } = await synth.preparePatchAsync(
                patch,
                stamp,
            );
            if (signal.aborted) {
                synth.discardPreparedPatch(updateId);
                throw new Error('Cancelled');
            }
            if (errors.length > 0) {
                return {
                    baselineUpdateId: transport.lastAppliedUpdateId,
                    errors,
                    moduleIdRemap,
                    placedVideo,
                    resetClock,
                    sub,
                    updateId,
                };
            }
            const staleAfterPrepare =
                synth.getTransportState().lastAppliedUpdateId !==
                transport.lastAppliedUpdateId;
            if (staleAfterPrepare && attempt < maxBaselineRetries) {
                synth.discardPreparedPatch(updateId);
                continue;
            }
            return {
                baselineUpdateId: transport.lastAppliedUpdateId,
                errors: [],
                moduleIdRemap,
                placedVideo,
                resetClock,
                sub,
                updateId,
            };
        }
    }

    /** Executes `request`'s slots and prepares the merged patch in the engine. */
    async function prepareSlotRun(
        request: DslExecuteRequest,
        registry: SlotRegistry,
        stamp: number,
        signal: AbortSignal,
    ): Promise<PreparedSlotRun> {
        const { editorSource, source, sourceId, targetSlotIds, uri } = request;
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
                        ...buildExecutionOptions(),
                        autoCommit: false,
                        editorSource,
                        targetSlotIds: targetSlotIds
                            ? new Set(targetSlotIds)
                            : undefined,
                        validatePatch: validatePatchGraph,
                    },
                ),
        );
        if (sub.status !== 'ok') {
            return { kind: 'non-ok' as const, sub };
        }
        const data = await preparePatchOffThread(sub, sourceId, stamp, signal);
        return { data, kind: 'prepared' as const };
    }

    function commitPreparedSlotSubprogram(
        request: DslExecuteRequest,
        stamp: number,
        registry: SlotRegistry,
        prepared: PreparedSlotRun,
    ): DSLExecuteResult {
        if (prepared.kind === 'non-ok') {
            return commitSlotSubprogram(request, stamp, registry, prepared.sub);
        }
        const { data } = prepared;
        const { sub } = data;
        const { execution } = sub;
        const { patch } = execution;
        if (data.errors.length > 0) {
            return {
                appliedPatch: patch,
                buttons: execution.buttons,
                callEndLines: execution.callEndLines,
                eqPanels: execution.eqPanels,
                errors: data.errors,
                interpolationResolutions: execution.interpolationResolutions,
                keyframesPanels: execution.keyframesPanels,
                moduleIdRemap: data.moduleIdRemap,
                partial: sub.partial,
                pianorolls: execution.pianorolls,
                queued: false,
                sliders: execution.sliders,
                slotDiff: sub.diff,
                slotErrors: sub.slotErrors,
                slotStatuses: sub.slotStatuses,
                sourceLocationMap: Object.fromEntries(
                    execution.sourceLocationMap,
                ),
                success: false,
                updateId: data.updateId,
                videoPreviews: execution.videoPreviews,
            };
        }
        const committed = synth.commitPreparedPatch(
            data.updateId,
            request.trigger,
            data.resetClock,
            request.atBar,
        );
        if (!committed) {
            return commitSlotSubprogram(request, stamp, registry, sub);
        }
        appliedPatch.record(patch, request.sourceId ?? null, data.updateId);
        updateVideoShader(data.placedVideo, data.updateId);
        if (request.uri !== undefined && request.version !== undefined) {
            lspSupervisor.updateRunRecords({
                mono: execution.moduleChannels,
                outputs: execution.outputResolutions,
                uri: request.uri,
                version: request.version,
            });
        }
        commitSlotRegistry(request.sourceId, registry, sub.plan);
        const after = synth.getTransportState();
        const queued = waitsForBar(
            request.trigger,
            data.resetClock,
            after.linkEnabled,
        );
        return {
            appliedPatch: patch,
            buttons: execution.buttons,
            callEndLines: execution.callEndLines,
            eqPanels: execution.eqPanels,
            errors: [],
            interpolationResolutions: execution.interpolationResolutions,
            keyframesPanels: execution.keyframesPanels,
            moduleIdRemap: data.moduleIdRemap,
            partial: sub.partial,
            pianorolls: execution.pianorolls,
            queued,
            sliders: execution.sliders,
            slotDiff: sub.diff,
            slotErrors: sub.slotErrors,
            slotStatuses: sub.slotStatuses,
            sourceLocationMap: Object.fromEntries(execution.sourceLocationMap),
            success: true,
            updateId: data.updateId,
            videoPreviews: execution.videoPreviews,
        };
    }

    function commitSlotSubprogram(
        request: DslExecuteRequest,
        stamp: number,
        registry: SlotRegistry,
        sub: SlotSubprogramResult,
    ): DSLExecuteResult {
        if (sub.status !== 'ok') {
            throw slotsRunError(request.source, sub);
        }
        const result = submitExecution(request, stamp, sub.execution);
        if (result.success) {
            commitSlotRegistry(request.sourceId, registry, sub.plan);
        }
        return {
            ...result,
            partial: sub.partial,
            slotDiff: sub.diff,
            slotErrors: sub.slotErrors,
            slotStatuses: sub.slotStatuses,
        };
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
