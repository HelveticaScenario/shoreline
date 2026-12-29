import { pathToFileURL } from 'node:url';
import * as path from 'path';
import type { DslExecuteRequest, DSLExecuteResult } from '../shared/ipcTypes';
import {
    isSessionUntitledPath,
    toSessionRelativePath,
} from '../shared/sessionPaths';
import type { AssetManifestEntry } from '../shared/sessionTypes';
import { isBufferSwitch } from './bufferSwitch';
import type { ExecutedPatch } from './dsl/patchExecution';
import {
    enginePlacer,
    isSameSource,
    type EnginePlacement,
} from './enginePlacement';
import { executeResultOf } from './executeResult';
import type { PatchSubmission } from './patchSubmission';
import { stampToSend, waitsForBar } from './patchUpdateRetry';
import { reportRunActivity } from './runActivity';
import { runError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';
import type { StartedRun } from './submittedRuns';

interface StagedSessionPatch {
    executed: ExecutedPatch;
    placement: EnginePlacement;
    started: StartedRun;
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
    { execute }: SlotRunExecution,
    { noteRun, recordRun }: PatchSubmission,
) {
    const {
        activeWorkspaceRoot,
        appliedPatch,
        playedRuns,
        submittedRuns,
        synth,
    } = host;

    let stagedSessionPatch: StagedSessionPatch | null = null;
    let stagedSessionPrepareGen = 0;

    /**
     * Drops the staged patch. The engine stages one prepared patch, which a
     * local run may hold instead, so only this staging's own update goes.
     */
    function discardStaged(): void {
        const prev = stagedSessionPatch;
        stagedSessionPatch = null;
        submittedRuns.unstage();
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

        const started = submittedRuns.stage(source, synth.beginPatchUpdate());
        const executed = await execute({
            assets,
            signal,
            source,
            uri: sessionBufferUri(activeWorkspaceRoot(), bufferPath),
        });
        if (signal.aborted || gen !== stagedSessionPrepareGen) {
            return;
        }
        if (executed.status !== 'ok') {
            throw runError(source, executed);
        }

        // The run that commits names the buffer by its editor id, which this
        // phase does not know, so the playing patch counts as this buffer's
        // when its id resolves to the same session path.
        const placement = enginePlacer(
            host,
            executed.execution.patch,
            executed.execution.video,
            (playing) =>
                playing !== null &&
                toSessionRelativePath(activeWorkspaceRoot(), playing) ===
                    bufferPath,
        )();
        reportRunActivity({ kind: 'preparing' });
        const { errors, updateId } = await synth.preparePatchAsync(
            executed.execution.patch,
            stampToSend(
                synth,
                placement.playingSourceId !== null && !placement.reconciled,
                started.stamp,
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
        stagedSessionPatch = { executed, placement, started, updateId };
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
        submittedRuns.unstage();
        const transport = synth.getTransportState();
        appliedPatch.resolve(transport.lastCancelledUpdateId);
        const baseline = appliedPatch.baseline(transport.lastAppliedUpdateId);
        const { placement, started } = staged;
        // The command has each control as it was last left, and so does the
        // staged run of the buffer that plays once the control moves here too.
        const isItsPatch =
            request.source === started.request.source ||
            (placement.reconciled && request.source === started.source);
        if (
            !isItsPatch ||
            transport.lastAppliedUpdateId !== placement.baselineUpdateId ||
            isSameSource(request.sourceId)(baseline.sourceId) !==
                placement.reconciled
        ) {
            synth.discardPreparedPatch(staged.updateId);
            return null;
        }
        const resetClock = isBufferSwitch(baseline.sourceId, request.sourceId);
        playedRuns.check();
        const committed = synth.commitPreparedPatch(
            staged.updateId,
            request.trigger,
            resetClock,
            request.atBar,
        );
        if (!committed) {
            return null;
        }

        const { execution } = staged.executed;
        appliedPatch.record(
            execution.patch,
            request.sourceId ?? null,
            staged.updateId,
        );
        noteRun(request, execution, staged.updateId, placement.placedVideo);
        const source = recordRun(
            request,
            staged.started,
            {
                executed: staged.executed,
                moduleIdRemap: placement.moduleIdRemap,
            },
            staged.updateId,
            resetClock,
        );
        staged.executed.remapForEditor(request.editorSource ?? request.source);
        const queued = waitsForBar(
            request.trigger,
            resetClock,
            synth.getTransportState().linkEnabled,
        );
        const result = executeResultOf(execution, {
            errors: [],
            moduleIdRemap: placement.moduleIdRemap,
            queued,
            updateId: staged.updateId,
        });
        return { ...result, source };
    }

    return {
        discardPreparedSessionPatch,
        prepareSessionPatch,
        tryCommitStagedSessionPatch,
    };
}
