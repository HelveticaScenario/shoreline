import { useRef, useState } from 'react';
import type { QueuedTrigger } from '@modular/core';
import type {
    DSLExecuteResult,
    TransportSnapshot,
} from '../../../shared/ipcTypes';
import type { SlotStatusEntry } from '../../../shared/dsl/slotTypes';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import {
    clearLocalControlsDiverged,
    fromSessionBufferPath,
    isInMultiplayerSession,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import {
    flushActiveSliderDrag,
    flushPendingAutoClaims,
} from '../../session/sessionControlDrag';
import { setInterpolationResolutions } from '../../components/monaco/moduleStateTracking';
import electronAPI from '../../electronAPI';
import { getActiveEditor } from '../../keybindings/dispatch';
import type { EqPanelController } from '../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import type { MixerController } from '../../mixer/MixerController';
import type { EditorBuffer } from '../../types/editor';
import { getErrorMessage } from '../../utils/errorUtils';
import { getBufferId } from '../buffers';
import { type PatchUi, buildPatchUi, disposePatchUi } from '../patchUi';
import { NOT_RUNNING, type RunSettlement } from '../pendingRuns';
import {
    type SlotRunPayload,
    clearSlotRunState,
    recordFiredSlots,
    recordSlotRun,
} from '../slotRunState';
import { runActivity } from '../runActivity';
import { modelMatchesBuffer, reportClosing } from './runEditorModel';
import { slotRunOutcome } from './slotRunOutcome';
import { usePendingRuns } from './usePendingRuns';
import { useRunningBuffer } from './useRunningBuffer';
import { useShownPatchUi } from './useShownPatchUi';
import type { PatchErrors } from './usePatchErrors';

/** What a run waiting on the audio thread shows once it plays. */
interface QueuedRunUi {
    ui: PatchUi;
    clickMark: number;
    slotRun: SlotRunPayload;
    failure: string | null;
}

/**
 * Runs patches and owns what the running one puts on screen. An immediate
 * run shows its UI at once; a run queued for the next bar or beat shows it
 * when the audio thread applies it, and never if it is cancelled. Queued
 * runs settle independently, each when its own update lands.
 */
export function usePatchRunner({
    buffers,
    activeBufferId,
    activeSourceId,
    getCode,
    eqController,
    keyframesController,
    mixer,
    errors,
}: {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    /** Stable id of the active buffer, sent as the patch's source id so
     *  reconciliation and clock reset key on the buffer, not its path. */
    activeSourceId: string | undefined;
    /** The active buffer's text as the editor has it. */
    getCode: () => string;
    eqController: EqPanelController;
    keyframesController: KeyframesPanelController;
    mixer: MixerController;
    errors: PatchErrors;
}) {
    const [isClockRunning, setIsClockRunning] = useState(true);
    const {
        followSourceId,
        patchUi,
        setButtonValue,
        setSliderValue,
        show,
        showStopped,
        shownBufferId,
    } = useShownPatchUi(buffers, eqController, keyframesController, mixer);
    const pending = usePendingRuns<QueuedRunUi>();
    const { renameRunningBuffer, running, setRunning } = useRunningBuffer(
        buffers,
        mixer,
        followSourceId,
    );
    const lastResultRef = useRef<DSLExecuteResult | null>(null);

    /** Write mixer and panel drags still in flight into the source (and, in
     *  a session, the shared doc) so the run compiles edits the engine
     *  already plays. */
    const flushControlEdits = () => {
        eqController.flushCode();
        keyframesController.flushCode();
        mixer.edits.flush();
    };

    const executeLocal = async (params: {
        bufferId: string;
        sourceId: string | null;
        /** The patch file run, absolute; none for an untitled buffer. */
        filePath?: string;
        code: string;
        editorSource?: string;
        trigger?: QueuedTrigger;
        atBar?: number;
        fromSession?: boolean;
        sessionSeq?: number;
        sessionStaleSlots?: readonly string[];
        sessionHoleSlots?: readonly string[];
        sessionSlotStatuses?: readonly SlotStatusEntry[];
    }) => {
        const {
            atBar,
            bufferId,
            code,
            editorSource,
            filePath,
            fromSession,
            sessionHoleSlots,
            sessionSeq,
            sessionSlotStatuses,
            sessionStaleSlots,
            sourceId,
            trigger,
        } = params;
        // Incoming synced session runs discard interrupted local panel drags
        // instead of broadcasting stale old-patch drag state onto the new run.
        if (fromSession) {
            eqController.discardPending();
            keyframesController.discardPending();
            mixer.edits.flush();
        } else {
            flushControlEdits();
        }
        // A mute or solo click from here on is missing from the source this
        // run compiles, though the engine applies it on top of the patch.
        const clickMark = mixer.store.trackClickMark;
        const activeModel = getActiveEditor()?.getModel();
        const model = modelMatchesBuffer(activeModel, bufferId)
            ? activeModel
            : null;
        if (model) {
            reportClosing(model);
        }
        const result = await electronAPI.executeDSL({
            atBar,
            ...(editorSource !== undefined ? { editorSource } : {}),
            filePath,
            sessionSeq,
            source: code,
            sourceId: sourceId ?? undefined,
            trigger,
            uri: model?.uri.toString() ?? bufferId ?? undefined,
            version: model?.getVersionId(),
        });
        if (result.cancelled) {
            return;
        }
        lastResultRef.current = result;
        if (!result.success) {
            if (result.interpolationResolutions) {
                setInterpolationResolutions(result.interpolationResolutions);
            }
            errors.showFailure(result);
            return;
        }

        // While a queued update waits, the running marker already names its
        // buffer.
        const runBuffer = { bufferId, sourceId };
        setIsClockRunning(true);
        setRunning(runBuffer);
        const { failure, slotRun } = slotRunOutcome(result, {
            bufferId,
            code,
            editorSource,
            sessionHoleSlots,
            sessionSlotStatuses,
            sessionStaleSlots,
        });

        // Read at call time, so a run started as the editor mounts still
        // decorates it, while never attaching decorations to a different tab.
        const editorNow = getActiveEditor();
        const matchingEditor = modelMatchesBuffer(
            editorNow?.getModel(),
            bufferId,
        )
            ? editorNow
            : null;
        const ui = buildPatchUi(
            result,
            matchingEditor,
            eqController,
            keyframesController,
            bufferId,
            sourceId,
        );
        const queuedUi = { clickMark, failure, slotRun, ui };
        const queued =
            result.queued ?? (trigger === 'NextBar' || trigger === 'NextBeat');
        if (queued && result.updateId != null) {
            // The running patch's decorations stay until the update
            // applies, so its view zones keep working meanwhile.
            pending.add({
                payload: queuedUi,
                running: runBuffer,
                sentSlots:
                    result.route === 'slots' ? (result.sentSlots ?? []) : null,
                updateId: result.updateId,
            });
        } else {
            showRun(
                queuedUi,
                pending.runs.showNow(
                    result.updateId,
                    runBuffer,
                    result.route === 'slots' ? result.sentSlots : undefined,
                ),
            );
        }
    };

    /** Show a run that plays, with `heldSlots` still waiting to fire. */
    const showRun = (
        { clickMark, failure, slotRun, ui }: QueuedRunUi,
        heldSlots: ReadonlySet<string>,
    ) => {
        showRunFailure(failure);
        recordSlotRun({ ...slotRun, heldSlots });
        show(ui, clickMark);
    };

    /** Show the error of a run once what it plays is heard, or clear the last one's. */
    const showRunFailure = (failure: string | null) => {
        if (failure === null) {
            errors.clear();
        } else {
            errors.fail(failure);
        }
    };

    const run = async (trigger?: QueuedTrigger, targetBufferId?: string) => {
        const effectiveBufferId = targetBufferId ?? activeBufferId;
        if (!effectiveBufferId) {
            return;
        }
        if (isInMultiplayerSession()) {
            const relPath = toSessionBufferPath(effectiveBufferId);
            if (relPath) {
                // The Host compiles its shared doc, so drag previews must
                // reach it first.
                flushActiveSliderDrag();
                flushControlEdits();
                await flushPendingAutoClaims();
                // A superseded run settles as `cancelled`, which is not an
                // error; the Host's broadcast applies a committed one.
                await electronAPI.session.playbackRun(
                    relPath,
                    trigger ?? 'Immediate',
                );
                return;
            }
        }
        const target = buffers.find(
            (b) => getBufferId(b) === effectiveBufferId,
        );
        const matching = effectiveBufferId === activeBufferId ? null : target;
        await executeLocal({
            bufferId: effectiveBufferId,
            code: matching ? matching.content : getCode(),
            filePath: target?.kind === 'file' ? target.filePath : undefined,
            sourceId:
                effectiveBufferId === activeBufferId
                    ? (activeSourceId ?? null)
                    : (matching?.id ?? null),
            trigger,
        });
    };

    const submit = (trigger?: QueuedTrigger, targetBufferId?: string) => {
        const token = runActivity.begin();
        return run(trigger, targetBufferId)
            .catch((err) => {
                errors.fail(getErrorMessage(err, 'Unknown error'));
            })
            .finally(() => runActivity.end(token));
    };

    /** Apply a synced Play / Update / Stop command broadcast by the session Host. */
    const applySessionPlayback = (command: SessionPlaybackCommand) => {
        clearLocalControlsDiverged(true);
        if (command.kind === 'stop') {
            void stopLocal();
            return;
        }
        const absPath =
            fromSessionBufferPath(command.bufferPath) ?? command.bufferPath;
        const matching = buffers.find((b) => getBufferId(b) === absPath);
        const sourceId = matching?.id ?? absPath;
        const liveEditorSource =
            absPath === activeBufferId ? getCode() : matching?.content;
        const token = runActivity.begin();
        void executeLocal({
            atBar: command.atBar,
            bufferId: absPath,
            code: command.source,
            filePath: absPath,
            ...(liveEditorSource !== undefined &&
            liveEditorSource !== command.source
                ? { editorSource: liveEditorSource }
                : {}),
            fromSession: true,
            sessionHoleSlots: command.holeSlots,
            sessionSeq: command.seq,
            sessionSlotStatuses: command.slotStatuses,
            sessionStaleSlots: command.staleSlots,
            sourceId,
            trigger: command.trigger,
        })
            .catch((err) => {
                errors.fail(getErrorMessage(err, 'Unknown error'));
            })
            .finally(() => runActivity.end(token));
    };

    const applySettlement = (settlement: RunSettlement<QueuedRunUi>) => {
        const { payload } = settlement.run;
        if (settlement.kind === 'show') {
            showRun(payload, settlement.heldSlots);
            return;
        }
        disposePatchUi(payload.ui);
        if (settlement.kind === 'late') {
            const { bufferId, committedSource, source } = payload.slotRun;
            recordFiredSlots(
                bufferId,
                committedSource ?? source,
                settlement.firedSlots,
            );
        } else if (settlement.running) {
            setRunning(settlement.running);
        }
    };

    /** Show or drop the UI of queued runs as the audio thread applies or
     *  cancels them, asking the engine as `transport` polls. */
    const settleQueuedUpdate = (transport: TransportSnapshot) =>
        pending.settle(transport, applySettlement);

    const stopLocal = async () => {
        clearSlotRunState();
        for (const dropped of pending.clear()) {
            disposePatchUi(dropped.payload.ui);
        }
        await electronAPI.synthesizer.stop();
        setIsClockRunning(false);
        setRunning(NOT_RUNNING);
        showStopped();
    };

    const stop = async () => {
        if (isInMultiplayerSession()) {
            await electronAPI.session.playbackStop();
            return;
        }
        await stopLocal();
    };

    return {
        applySessionPlayback,
        getLastResult: () => lastResultRef.current,
        isClockRunning,
        patchUi,
        renameRunningBuffer,
        running,
        runningBufferId: running.bufferId,
        setButtonValue,
        setSliderValue,
        settleQueuedUpdate,
        shownBufferId,
        stop,
        stopLocal,
        submit,
    };
}
