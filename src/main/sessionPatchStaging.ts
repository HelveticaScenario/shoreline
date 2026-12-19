import { pathToFileURL } from 'node:url';
import * as path from 'path';
import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import {
    fromSessionRelativePath,
    isSessionUntitledPath,
    toSessionRelativePath,
} from '../shared/sessionPaths';
import type { CompiledVideoShader } from '../shared/video/videoGraph';
import { isBufferSwitch } from './bufferSwitch';
import { commitSlotRegistry, slotRegistryFor } from './committedSlots';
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

interface StagedSessionPatch {
    baselineUpdateId: number;
    bufferPath: string;
    moduleIdRemap: Record<string, string>;
    placedVideo: CompiledVideoShader | null;
    shouldReconcile: boolean;
    source: string;
    sub: Extract<SlotSubprogramResult, { status: 'ok' }>;
    updateId: number;
}

/**
 * The two phases of a session playback commit: `prepareSessionPatch` builds
 * the patch in the engine ahead of the shared bar, and
 * `tryCommitStagedSessionPatch` commits it when the run of the same source
 * arrives.
 */
export function createSessionPatchStaging(
    host: SlotRunHost,
    { executeSlotsWithAssetPreload, lspSubprogramTranspiler }: SlotRunExecution,
) {
    const {
        activeWorkspaceRoot,
        appliedPatch,
        buildExecutionOptions,
        lspSupervisor,
        remapOptions,
        synth,
        videoTapSlots,
    } = host;

    let stagedSessionPatch: StagedSessionPatch | null = null;
    let stagedSessionPrepareGen = 0;

    function discardPreparedSessionPatch(): void {
        stagedSessionPrepareGen += 1;
        const prev = stagedSessionPatch;
        stagedSessionPatch = null;
        try {
            synth.discardPreparedPatch(prev?.updateId);
        } catch {
            // Ignore if engine was shut down.
        }
    }

    async function prepareSessionPatch(
        bufferPath: string,
        source: string,
        signal: AbortSignal,
    ): Promise<void> {
        const gen = ++stagedSessionPrepareGen;
        const prev = stagedSessionPatch;
        stagedSessionPatch = null;
        try {
            synth.discardPreparedPatch(prev?.updateId);
        } catch {
            // Ignore if engine was shut down.
        }
        if (signal.aborted) {
            return;
        }

        const stamp = synth.beginPatchUpdate();
        const root = activeWorkspaceRoot();
        const uri =
            root && !isSessionUntitledPath(bufferPath)
                ? pathToFileURL(path.join(root, bufferPath)).href
                : undefined;
        const sessionSourceKey = fromSessionRelativePath(root, bufferPath);
        const registry = slotRegistryFor(sessionSourceKey ?? undefined);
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
                        validatePatch: validatePatchGraph,
                    },
                ),
        );
        if (signal.aborted || gen !== stagedSessionPrepareGen) {
            return;
        }
        if (sub.status !== 'ok') {
            throw slotsRunError(source, sub);
        }

        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const lastRel = toSessionRelativePath(
            activeWorkspaceRoot(),
            baseline.sourceId,
        );
        const shouldReconcile =
            lastRel !== null &&
            lastRel === bufferPath &&
            baseline.patchGraph !== null;

        const { patch } = sub.execution;
        patch.moduleIdRemaps = [];
        const { moduleIdRemap } = reconcilePatchBySimilarity(
            patch,
            shouldReconcile ? baseline.patchGraph : null,
            remapOptions,
        );
        patch.moduleIdRemaps = Object.entries(moduleIdRemap).map(
            ([from, to]) => ({ from, to }),
        );
        const placedVideo = videoTapSlots.assign(
            patch,
            sub.execution.video,
            shouldReconcile ? baseline.patchGraph : null,
            moduleIdRemap,
        );
        if (signal.aborted || gen !== stagedSessionPrepareGen) {
            return;
        }

        const { errors, updateId } = await synth.preparePatchAsync(
            patch,
            stamp,
        );
        if (errors.length > 0) {
            throw new Error(
                errors.map((e) => e.message).join('\n') ||
                    'Patch preparation failed',
            );
        }
        if (signal.aborted || gen !== stagedSessionPrepareGen) {
            synth.discardPreparedPatch(updateId);
            return;
        }

        stagedSessionPatch = {
            baselineUpdateId: transport.lastAppliedUpdateId,
            bufferPath,
            moduleIdRemap,
            placedVideo,
            shouldReconcile,
            source,
            sub,
            updateId,
        };
    }

    function tryCommitStagedSessionPatch(
        request: DslExecuteRequest,
        registry: SlotRegistry,
    ): DSLExecuteResult | null {
        const staged = stagedSessionPatch;
        if (!staged) {
            return null;
        }
        stagedSessionPatch = null;
        if (staged.source !== request.source) {
            synth.discardPreparedPatch(staged.updateId);
            return null;
        }
        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const lastAppliedSourceId = baseline.sourceId;
        const shouldReconcile =
            Boolean(request.sourceId) &&
            lastAppliedSourceId === request.sourceId;
        const resetClock = isBufferSwitch(
            lastAppliedSourceId,
            request.sourceId,
        );
        if (
            transport.lastAppliedUpdateId !== staged.baselineUpdateId ||
            shouldReconcile !== staged.shouldReconcile
        ) {
            synth.discardPreparedPatch(staged.updateId);
            return null;
        }
        const committed = synth.commitPreparedPatch(
            staged.updateId,
            request.trigger,
            resetClock,
            request.atBar,
        );
        if (!committed) {
            return null;
        }

        const { execution } = staged.sub;
        const { patch } = execution;
        appliedPatch.record(patch, request.sourceId ?? null, staged.updateId);
        updateVideoShader(staged.placedVideo, staged.updateId);
        if (request.uri !== undefined && request.version !== undefined) {
            lspSupervisor.updateRunRecords({
                mono: execution.moduleChannels,
                outputs: execution.outputResolutions,
                uri: request.uri,
                version: request.version,
            });
        }
        commitSlotRegistry(request.sourceId, registry, staged.sub.plan);
        if (
            request.editorSource !== undefined &&
            request.editorSource !== request.source
        ) {
            staged.sub.remapForEditor(request.editorSource);
        }
        const after = synth.getTransportState();
        const queued = waitsForBar(
            request.trigger,
            resetClock,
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
            moduleIdRemap: staged.moduleIdRemap,
            partial: staged.sub.partial,
            pianorolls: execution.pianorolls,
            queued,
            sliders: execution.sliders,
            slotDiff: staged.sub.diff,
            slotErrors: staged.sub.slotErrors,
            slotStatuses: staged.sub.slotStatuses,
            sourceLocationMap: Object.fromEntries(execution.sourceLocationMap),
            success: true,
            updateId: staged.updateId,
            videoPreviews: execution.videoPreviews,
        };
    }

    return {
        discardPreparedSessionPatch,
        prepareSessionPatch,
        tryCommitStagedSessionPatch,
    };
}
