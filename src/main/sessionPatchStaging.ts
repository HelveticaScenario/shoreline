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
import type { AssetManifestEntry } from '../shared/sessionTypes';
import { isBufferSwitch } from './bufferSwitch';
import {
    executeSlotSubprograms,
    type SlotSubprogramResult,
} from './dsl/slotExecutor';
import {
    enginePlacer,
    isSameSource,
    type EnginePlacement,
} from './enginePlacement';
import { executeResultOf } from './executeResult';
import type { PatchSubmission } from './patchSubmission';
import { stampToSend, waitsForBar } from './patchUpdateRetry';
import { reportRunActivity } from './runActivity';
import { slotsRunError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';

interface StagedSessionPatch {
    placement: EnginePlacement;
    source: string;
    sub: Extract<SlotSubprogramResult, { status: 'ok' }>;
    updateId: number;
}

/**
 * The language server URI of session buffer `bufferPath`, or undefined for an
 * untitled buffer, which has no file.
 */
export function sessionBufferUri(
    root: string | null,
    bufferPath: string,
): string | undefined {
    return root && !isSessionUntitledPath(bufferPath)
        ? pathToFileURL(path.join(root, bufferPath)).href
        : undefined;
}

/**
 * The two phases of a session playback commit: `prepareSessionPatch` builds
 * the patch in the engine ahead of the shared bar, and
 * `tryCommitStagedSessionPatch` commits it when the run of the same source
 * arrives.
 */
export function createSessionPatchStaging(
    host: SlotRunHost,
    {
        executeSlotsWithAssetPreload,
        executionOptions,
        lspSubprogramTranspiler,
    }: SlotRunExecution,
    { noteRun }: PatchSubmission,
) {
    const { activeWorkspaceRoot, appliedPatch, committedSlots, synth } = host;

    let stagedSessionPatch: StagedSessionPatch | null = null;
    let stagedSessionPrepareGen = 0;

    /**
     * Drops the staged patch. The engine stages one prepared patch, which a
     * local run may hold instead, so only this staging's own update goes.
     */
    function discardStaged(): void {
        const prev = stagedSessionPatch;
        stagedSessionPatch = null;
        if (prev === null) {
            return;
        }
        try {
            synth.discardPreparedPatch(prev.updateId);
        } catch {
            // Ignore if engine was shut down.
        }
    }

    function discardPreparedSessionPatch(): void {
        stagedSessionPrepareGen += 1;
        discardStaged();
    }

    async function prepareSessionPatch(
        bufferPath: string,
        source: string,
        assets: readonly AssetManifestEntry[],
        signal: AbortSignal,
    ): Promise<void> {
        const gen = ++stagedSessionPrepareGen;
        discardStaged();
        if (signal.aborted) {
            return;
        }

        const stamp = synth.beginPatchUpdate();
        const root = activeWorkspaceRoot();
        const uri = sessionBufferUri(root, bufferPath);
        const registry = committedSlots.registryFor(
            fromSessionRelativePath(root, bufferPath) ?? undefined,
            synth.getTransportState().lastCancelledUpdateId,
        );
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
                        validatePatch: validatePatchGraph,
                    },
                ),
            assets,
        );
        if (signal.aborted || gen !== stagedSessionPrepareGen) {
            return;
        }
        if (sub.status !== 'ok') {
            throw slotsRunError(source, sub);
        }

        // The run that commits names the buffer by its editor id, which this
        // phase does not know, so the playing patch counts as this buffer's
        // when its id resolves to the same session path.
        const placement = enginePlacer(
            host,
            sub.execution.patch,
            sub.execution.video,
            (playing) =>
                playing !== null &&
                toSessionRelativePath(activeWorkspaceRoot(), playing) ===
                    bufferPath,
        )();
        reportRunActivity({ kind: 'preparing' });
        const { errors, updateId } = await synth.preparePatchAsync(
            sub.execution.patch,
            stampToSend(
                synth,
                placement.playingSourceId !== null && !placement.reconciled,
                stamp,
            ),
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
        stagedSessionPatch = { placement, source, sub, updateId };
    }

    /**
     * Commits the staged patch for `request`, or returns null when it is not
     * `request`'s patch or the engine moved on since it was placed, for the
     * run to go the slow way.
     */
    function tryCommitStagedSessionPatch(
        request: DslExecuteRequest,
    ): DSLExecuteResult | null {
        const staged = stagedSessionPatch;
        if (!staged) {
            return null;
        }
        stagedSessionPatch = null;
        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const { placement } = staged;
        if (
            staged.source !== request.source ||
            transport.lastAppliedUpdateId !== placement.baselineUpdateId ||
            isSameSource(request.sourceId)(baseline.sourceId) !==
                placement.reconciled
        ) {
            synth.discardPreparedPatch(staged.updateId);
            return null;
        }
        const resetClock = isBufferSwitch(baseline.sourceId, request.sourceId);
        const committed = synth.commitPreparedPatch(
            staged.updateId,
            request.trigger,
            resetClock,
            request.atBar,
        );
        if (!committed) {
            return null;
        }

        // Before anything reads the locations, which are all shown in the
        // editor's text.
        if (
            request.editorSource !== undefined &&
            request.editorSource !== request.source
        ) {
            staged.sub.remapForEditor(request.editorSource);
        }
        const { execution } = staged.sub;
        appliedPatch.record(
            execution.patch,
            request.sourceId ?? null,
            staged.updateId,
        );
        noteRun(request, execution, staged.updateId, placement.placedVideo);
        committedSlots.record(
            request.sourceId,
            request.source,
            { moduleIdRemap: placement.moduleIdRemap, sub: staged.sub },
            staged.updateId,
        );
        const queued = waitsForBar(
            request.trigger,
            resetClock,
            synth.getTransportState().linkEnabled,
        );
        return executeResultOf(
            execution,
            {
                errors: [],
                moduleIdRemap: placement.moduleIdRemap,
                queued,
                updateId: staged.updateId,
            },
            staged.sub,
        );
    }

    return {
        discardPreparedSessionPatch,
        prepareSessionPatch,
        tryCommitStagedSessionPatch,
    };
}
