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
import { isBufferSwitch } from './bufferSwitch';
import { registryFor } from './committedSlots';
import {
    executeSlotSubprograms,
    type SlotSubprogramResult,
} from './dsl/slotExecutor';
import {
    enginePlacer,
    isSameSource,
    type EnginePlacement,
} from './enginePlacement';
import type { PatchSubmission } from './patchSubmission';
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
    { finishPreparedCommit }: PatchSubmission,
) {
    const { activeWorkspaceRoot, ledger, returns, sessionCommits, synth } =
        host;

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
        signal: AbortSignal,
    ): Promise<void> {
        const gen = ++stagedSessionPrepareGen;
        await sessionCommits.idle();
        if (signal.aborted || gen !== stagedSessionPrepareGen) {
            return;
        }
        discardStaged();

        const stamp = synth.beginPatchUpdate();
        const root = activeWorkspaceRoot();
        const uri = sessionBufferUri(root, bufferPath);
        const registry = registryFor(
            ledger,
            fromSessionRelativePath(root, bufferPath) ?? undefined,
            returns,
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
        const baseline = ledger.baseline();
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
        const commit = synth.commitPreparedPatch(
            staged.updateId,
            request.trigger,
            resetClock,
            request.atBar,
        );
        if (!commit) {
            return null;
        }

        if (
            request.editorSource !== undefined &&
            request.editorSource !== request.source
        ) {
            staged.sub.remapForEditor(request.editorSource);
        }
        return finishPreparedCommit(request, staged.sub, {
            commit,
            placement,
            resetClock,
            updateId: staged.updateId,
        });
    }

    return {
        discardPreparedSessionPatch,
        prepareSessionPatch,
        tryCommitStagedSessionPatch,
    };
}
