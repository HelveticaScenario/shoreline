import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { QueuedTrigger } from '@modular/core';
import type { editor } from 'monaco-editor';
import type {
    DSLExecuteResult,
    TransportSnapshot,
} from '../../../shared/ipcTypes';
import { isSessionUntitledPath } from '../../../shared/sessionPaths';
import type {
    SessionNeededEdit,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import {
    currentSessionKey,
    fromSessionBufferPath,
    getSessionBridgeState,
    isGuestSession,
    isInMultiplayerSession,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import { modelShowsBuffer } from '../../components/monaco/monacoHelpers';
import { flushActiveSliderDrag } from '../../session/sessionControlDrag';
import { setInterpolationResolutions } from '../../components/monaco/moduleStateTracking';
import electronAPI from '../../electronAPI';
import { getActiveEditor } from '../../keybindings/dispatch';
import type { EqPanelController } from '../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import type { MixerController } from '../../mixer/MixerController';
import type { EditorBuffer } from '../../types/editor';
import { getErrorMessage } from '../../utils/errorUtils';
import { getBufferId, isUntitledId } from '../buffers';
import {
    syncControls,
    syncOutput,
    syncVideoStrip,
    syncedModuleIds,
} from '../engineSync';
import {
    NO_PATCH_UI,
    type PatchUi,
    buildPatchUi,
    disposePatchUi,
    releaseRunningPatchUi,
    withPathMoved,
} from '../patchUi';
import {
    type PendingSlotRun,
    beginSlotRun,
    clearSlotRunState,
    dropSlotRun,
    recordSlotRun,
    renameSlotRunBuffer,
} from '../slotRunState';
import { neededEditsMessage } from '../neededEdits';
import { remapPath } from '../remapPath';
import { runActivity } from '../runActivity';
import { type RunBuffer, saveRunBuffers } from '../runBuffers';
import { SessionPlayhead } from '../sessionPlayhead';
import type { PatchErrors } from './usePatchErrors';

/** The buffer the running patch came from, or nulls while none runs. */
type RunningBuffer = { [Field in keyof RunBuffer]: RunBuffer[Field] | null };

const NOT_RUNNING: RunningBuffer = { bufferId: null, sourceId: null };

/** `running` once `oldPath`, its buffer's file or a folder holding it, moves to
 *  `newPath`. */
const withBufferMoved = (
    running: RunningBuffer,
    oldPath: string,
    newPath: string,
): RunningBuffer => ({
    bufferId: running.bufferId && remapPath(running.bufferId, oldPath, newPath),
    sourceId: running.sourceId && remapPath(running.sourceId, oldPath, newPath),
});

/** The patch a session returns to when its queued update is cancelled. */
type SessionPlaying = Extract<
    SessionPlaybackCommand,
    { kind: 'cancel' }
>['playing'];

/** How often a session's cancel looks for what became of its update. */
const CANCEL_POLL_MS = 50;

/** The active editor, when it shows buffer `bufferId`. */
export function editorShowing(
    bufferId: string,
): editor.IStandaloneCodeEditor | null {
    const active = getActiveEditor();
    return modelShowsBuffer(active?.getModel(), bufferId) ? active : null;
}

/** `controls`, with `value` on the one module `moduleId` runs. */
function withValue<C extends { moduleId: string; value: V }, V>(
    controls: C[],
    moduleId: string,
    value: V,
): C[] {
    return controls.map((control) =>
        control.moduleId === moduleId ? { ...control, value } : control,
    );
}

/** Editor models whose closing Main hears about. */
const reported = new WeakSet<editor.ITextModel>();

/** Tells Main when `model`, which a patch runs from, closes. */
function reportClosing(model: editor.ITextModel): void {
    if (!reported.has(model)) {
        reported.add(model);
        const uri = model.uri.toString();
        model.onWillDispose(() => {
            void electronAPI.languageServer.patchClosed(uri);
        });
    }
}

/**
 * Runs patches and owns what the running one puts on screen. An immediate
 * run shows its UI at once; a run queued for the next bar or beat shows it
 * when the audio thread applies the update, and never if it is cancelled.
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
    const [running, setRunning] = useState(NOT_RUNNING);
    const [shownBufferId, setShownBufferId] = useState<string | null>(null);
    const [patchUi, setPatchUi] = useState(NO_PATCH_UI);
    /** The UI on screen, whose editor decorations are released when the
     *  next one replaces it. */
    const shownRef = useRef(NO_PATCH_UI);
    /** The UI of a queued update the audio thread has yet to apply, and the
     *  running buffer to point back at if it is cancelled. */
    const pendingRef = useRef<{
        updateId: number;
        ui: PatchUi;
        clickMark: number;
        previousRunning: RunningBuffer;
        slotRun: PendingSlotRun;
        sessionSeq: number | undefined;
    } | null>(null);
    const buffersRef = useRef(buffers);
    useEffect(() => {
        buffersRef.current = buffers;
    }, [buffers]);
    /** What a session cancelled its queued update back to, while the audio
     *  thread may still apply that update first. */
    const cancelledToRef = useRef<SessionPlaying | null>(null);
    const playheadRef = useRef(new SessionPlayhead());
    /** Synced runs compiling, which a cancelled update may be among. */
    const compilingRef = useRef(0);
    /** Runs of this window's own compiling for the next bar or beat. */
    const compilingOwnRef = useRef(0);
    const lastResultRef = useRef<DSLExecuteResult | null>(null);
    /** Bumped by each show and stop, so what the engine answers for an
     *  earlier show is ignored. */
    const syncGenRef = useRef(0);
    /** Whether a run or a stop has settled what this window shows. */
    const settledRef = useRef(false);
    const runningRef = useRef(running);
    useEffect(() => {
        const prev = runningRef.current;
        if (
            prev.sourceId !== null &&
            prev.sourceId === running.sourceId &&
            prev.bufferId !== null &&
            running.bufferId !== null &&
            prev.bufferId !== running.bufferId
        ) {
            renameSlotRunBuffer(prev.bufferId, running.bufferId);
        }
        runningRef.current = running;
    }, [running]);
    const shownSourceId = patchUi.sourceId;
    useEffect(() => {
        // Until then the buffers kept are the ones to pick up.
        if (!settledRef.current) {
            return;
        }
        const shown = { bufferId: shownBufferId, sourceId: shownSourceId };
        saveRunBuffers(
            [shown, running].filter(
                (b): b is RunBuffer =>
                    b.bufferId !== null && b.sourceId !== null,
            ),
        );
    }, [running, shownBufferId, shownSourceId]);
    // The mixers show the patch on screen until another takes over, also
    // once it is stopped. Each `patchUi` can bring them another buffer.
    useEffect(() => {
        mixer.edits.buffer.follow(buffers);
    }, [mixer, buffers, patchUi]);

    // Saving an untitled buffer or renaming a file changes the running
    // buffer's path identity, which follows it here. An untitled buffer's
    // path identity is its id, which a new untitled buffer reuses, so once
    // the running one closes no buffer holds the running patch; a closed
    // file keeps its path, and reconciles to its buffer id once opened.
    if (running.sourceId !== null) {
        const buffer = buffers.find((b) => b.id === running.sourceId);
        if (buffer && getBufferId(buffer) !== running.bufferId) {
            setRunning({ ...running, bufferId: getBufferId(buffer) });
        } else if (!buffer && isUntitledId(running.sourceId)) {
            setRunning(NOT_RUNNING);
        } else if (!buffer && running.bufferId !== null) {
            const opened = buffers.find(
                (b) => getBufferId(b) === running.bufferId,
            );
            if (opened && opened.id !== running.sourceId) {
                const prevSourceId = running.sourceId;
                setRunning({ bufferId: running.bufferId, sourceId: opened.id });
                setPatchUi((prev) =>
                    prev.sourceId === prevSourceId
                        ? { ...prev, sourceId: opened.id }
                        : prev,
                );
            }
        }
    }

    if (patchUi.sourceId !== null) {
        const shownBuf = buffers.find((b) => b.id === patchUi.sourceId);
        const bufferId = shownBuf && getBufferId(shownBuf);
        if (bufferId && bufferId !== shownBufferId) {
            setShownBufferId(bufferId);
            if (shownBufferId !== null) {
                setPatchUi(withPathMoved(patchUi, shownBufferId, bufferId));
            }
        }
    }

    /** Show the blends and levels the engine has for `ui`'s video tracks,
     *  unless another UI than the one of `gen` shows by then. */
    const syncVideo = ({ updateId, videoStrips }: PatchUi, gen: number) => {
        if (videoStrips.length === 0 || updateId === undefined) {
            return;
        }
        void electronAPI.synthesizer
            .getVideoMix(updateId)
            .then((mix) => {
                if (!mix || syncGenRef.current !== gen) {
                    return;
                }
                for (const initial of videoStrips) {
                    mixer.store.updateVideoStrip(initial.key, (current) =>
                        syncVideoStrip(current, initial, mix),
                    );
                }
            })
            .catch(() => {});
    };

    /** Point the queued update, if any, at the path its buffer moved to. */
    const movePending = (oldPath: string, newPath: string) => {
        const pending = pendingRef.current;
        if (!pending) {
            return;
        }
        const { previousRunning, ui } = pending;
        pendingRef.current = {
            ...pending,
            previousRunning: withBufferMoved(previousRunning, oldPath, newPath),
            ui: {
                ...withPathMoved(ui, oldPath, newPath),
                bufferId: remapPath(ui.bufferId, oldPath, newPath),
            },
        };
    };
    const movePendingToOpen = useEffectEvent(() => {
        const ui = pendingRef.current?.ui;
        const buffer = ui && buffers.find((b) => b.id === ui.sourceId);
        if (buffer && getBufferId(buffer) !== ui.bufferId) {
            movePending(ui.bufferId, getBufferId(buffer));
        }
    });
    useEffect(() => movePendingToOpen(), [buffers]);

    /** Show `ui`, from a run started when the mixer's track click count
     *  was `clickMark`. */
    const show = (ui: PatchUi, clickMark: number) => {
        const gen = ++syncGenRef.current;
        eqController.commit(ui.eqPanels);
        keyframesController.commit(ui.keyframesPanels);
        mixer.commit({
            anchors: ui.mixerAnchors,
            bufferPath: ui.bufferId,
            clickMark,
            gates: ui.mixerGates,
            outputs: ui.vuOutputs,
            sourceId: ui.sourceId,
            updateId: ui.updateId,
            videoStrips: ui.videoStrips,
        });
        releaseRunningPatchUi(shownRef.current);
        shownRef.current = ui;
        setShownBufferId(ui.bufferId);
        setPatchUi(ui);
        if (ui.interpolationResolutions) {
            setInterpolationResolutions(ui.interpolationResolutions);
        }
        // Control edits made while the run compiled or waited for its bar are
        // in the engine but missing from `ui`.
        syncVideo(ui, gen);
        const ids = syncedModuleIds(ui);
        if (ids.length === 0) {
            return;
        }
        void electronAPI.synthesizer
            .getModuleParams(ids)
            .then((params) => {
                if (syncGenRef.current !== gen) {
                    return;
                }
                for (const initial of ui.vuOutputs) {
                    mixer.store.updateOutput(initial.key, (current) =>
                        syncOutput(current, initial, params),
                    );
                }
                setPatchUi((prev) => syncControls(prev, ui, params));
            })
            .catch(() => {});
    };

    /** Write mixer and panel drags still in flight into the source (and, in
     *  a session, the shared doc) so the run compiles edits the engine
     *  already plays. */
    const flushControlEdits = () => {
        eqController.flushCode();
        keyframesController.flushCode();
        mixer.edits.flush();
    };

    /** Put a run the engine took on screen: at once, or when the audio
     *  thread applies it if `result` says it is queued. */
    const present = (
        result: DSLExecuteResult,
        {
            clickMark,
            sessionSeq,
            slotRun,
            wasPlaying = false,
        }: {
            clickMark: number;
            /** The `seq` of a run the session's host sent. */
            sessionSeq?: number;
            slotRun: PendingSlotRun;
            /** Whether it played before this window loaded. */
            wasPlaying?: boolean;
        },
    ) => {
        // Its buffer may have been saved under another path as it compiled.
        const buffer = buffersRef.current.find(
            (b) => b.id === slotRun.sourceId,
        );
        if (buffer) {
            renameSlotRunBuffer(slotRun.bufferId, getBufferId(buffer));
        }
        const { bufferId, sourceId } = slotRun;
        settledRef.current = true;
        lastResultRef.current = result;
        // While a queued update waits, the running marker already names its
        // buffer; the patch that plays is the one that update would replace.
        const previousRunning =
            pendingRef.current?.previousRunning ?? runningRef.current;
        setIsClockRunning(true);
        setRunning({ bufferId, sourceId });

        // Read at call time, so a run started as the editor mounts still
        // decorates it, while never attaching decorations to a different tab.
        const ui = buildPatchUi(
            result,
            editorShowing(bufferId),
            eqController,
            keyframesController,
            bufferId,
            sourceId,
        );
        // A run of this window's own replaces what the session plays here.
        if (sessionSeq === undefined) {
            cancelledToRef.current = null;
        }
        // A queued update that was never applied gives way to this one.
        if (pendingRef.current) {
            disposePatchUi(pendingRef.current.ui);
            dropSlotRun(pendingRef.current.slotRun);
        }
        if (result.queued && result.updateId != null) {
            // The running patch's decorations stay until the update
            // applies, so its view zones keep working meanwhile.
            pendingRef.current = {
                clickMark,
                previousRunning,
                sessionSeq,
                slotRun,
                ui,
                updateId: result.updateId,
            };
        } else {
            pendingRef.current = null;
            playheadRef.current.applied(sessionSeq);
            errors.clear();
            recordSlotRun(slotRun, wasPlaying);
            show(ui, clickMark);
        }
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
        senderId?: string;
        /** The `seq` of a run the session's host sent. */
        sessionSeq?: number;
    }) => {
        const {
            atBar,
            bufferId,
            code,
            editorSource,
            filePath,
            senderId,
            sessionSeq,
            sourceId,
            trigger,
        } = params;
        // Incoming synced session runs discard interrupted local panel drags
        // instead of broadcasting stale old-patch drag state onto the new run.
        if (sessionSeq !== undefined) {
            eqController.discardPending();
            keyframesController.discardPending();
            mixer.edits.flush();
        }
        // A mute or solo click from here on is missing from the source this
        // run compiles, though the engine applies it on top of the patch.
        const clickMark = mixer.store.trackClickMark;
        const model = editorShowing(bufferId)?.getModel();
        if (model) {
            reportClosing(model);
        }
        const slotRun = beginSlotRun({ bufferId, source: code, sourceId });
        const isOwnQueued =
            sessionSeq === undefined &&
            (trigger === 'NextBar' || trigger === 'NextBeat');
        compilingOwnRef.current += isOwnQueued ? 1 : 0;
        const executed = electronAPI.executeDSL({
            atBar,
            ...(editorSource !== undefined ? { editorSource } : {}),
            filePath,
            senderId,
            source: code,
            sourceId: sourceId ?? undefined,
            trigger,
            uri: model?.uri.toString() ?? bufferId ?? undefined,
            version: model?.getVersionId(),
        });
        const result = await executed
            .catch((err: unknown) => {
                dropSlotRun(slotRun);
                throw err;
            })
            .finally(() => {
                compilingOwnRef.current -= isOwnQueued ? 1 : 0;
            });
        if (result.cancelled) {
            dropSlotRun(slotRun);
            return;
        }
        lastResultRef.current = result;
        if (!result.success) {
            dropSlotRun(slotRun);
            if (result.interpolationResolutions) {
                setInterpolationResolutions(result.interpolationResolutions);
            }
            errors.showFailure(result);
            return;
        }

        slotRun.source = result.source ?? slotRun.source;
        const queued =
            result.queued ?? (trigger === 'NextBar' || trigger === 'NextBeat');
        present({ ...result, queued }, { clickMark, sessionSeq, slotRun });
    };

    /**
     * Show the patches the engine plays and holds, run from `runBuffers`
     * before this window loaded, unless this window has run or stopped one.
     */
    const pickUp = async (runBuffers: readonly RunBuffer[]) => {
        const clickMark = mixer.store.trackClickMark;
        const shown = runBuffers.find((b) => editorShowing(b.bufferId));
        const model = shown && editorShowing(shown.bufferId)?.getModel();
        const runs = await electronAPI.getStandingRuns(
            shown && model
                ? {
                      editor: {
                          source: model.getValue(),
                          sourceId: shown.sourceId,
                          uri: model.uri.toString(),
                          version: model.getVersionId(),
                      },
                  }
                : {},
        );
        if (settledRef.current) {
            return;
        }
        if (model) {
            reportClosing(model);
        }
        for (const { result, source, sourceId } of runs) {
            const buffer = runBuffers.find((b) => b.sourceId === sourceId);
            if (!buffer) {
                continue;
            }
            present(result, {
                clickMark,
                slotRun: beginSlotRun({ ...buffer, source }),
                wasPlaying: !result.queued,
            });
        }
    };

    /** An update plays the `accepted` edits of others too if it needs them. */
    const run = async (
        trigger?: QueuedTrigger,
        targetBufferId?: string,
        accepted: readonly SessionNeededEdit[] = [],
    ) => {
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
                // A superseded run settles as `cancelled`, which is not an
                // error; the Host's broadcast applies a committed one.
                const result = await electronAPI.session.playbackRun(
                    relPath,
                    trigger ?? 'Immediate',
                    accepted,
                );
                if (result.kind === 'needs') {
                    const { edits, isUnfinished } = result;
                    const { peers } = getSessionBridgeState().snapshot;
                    errors.fail(
                        neededEditsMessage(edits, isUnfinished, peers),
                        isUnfinished
                            ? undefined
                            : {
                                  label: 'Update with those edits',
                                  run: () =>
                                      void submit(
                                          trigger,
                                          effectiveBufferId,
                                          edits,
                                      ),
                              },
                    );
                }
                return;
            }
        }
        // Before the text is read, so the run compiles what the drags wrote.
        flushControlEdits();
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

    const submit = (
        trigger?: QueuedTrigger,
        targetBufferId?: string,
        accepted?: readonly SessionNeededEdit[],
    ) => {
        const token = runActivity.begin();
        return run(trigger, targetBufferId, accepted)
            .catch((err) => {
                errors.fail(getErrorMessage(err, 'Unknown error'));
            })
            .finally(() => runActivity.end(token));
    };

    /** Apply a synced Play / Update / Stop command broadcast by the session Host. */
    const applySessionPlayback = (command: SessionPlaybackCommand) => {
        cancelledToRef.current = null;
        if (command.kind === 'stop') {
            void stopLocal();
        } else if (command.kind === 'run') {
            runFromSession(command);
        } else if (pendingRef.current || compilingRef.current > 0) {
            void cancelBackTo(command.playing);
        } else {
            returnTo(command.playing, runningRef.current);
        }
    };

    /**
     * Cancels the queued update and sees it settle, on a timer because a
     * hidden window draws no frames.
     */
    const cancelBackTo = async (playing: SessionPlaying) => {
        const { synthesizer } = electronAPI;
        cancelledToRef.current = playing;
        await synthesizer.cancelQueuedUpdate();
        while (cancelledToRef.current === playing) {
            settleQueuedUpdate(await synthesizer.getTransportState());
            await new Promise((resolve) => {
                setTimeout(resolve, CANCEL_POLL_MS);
            });
        }
    };

    /**
     * Plays what the session does after a cancelled update, unless this window
     * still does: `current` is what it has running.
     */
    const returnTo = (playing: SessionPlaying, current: RunningBuffer) => {
        cancelledToRef.current = null;
        if (
            current.bufferId === null ||
            !playheadRef.current.isAt(playing.seq, !isGuestSession())
        ) {
            runFromSession({ ...playing, trigger: 'Immediate' });
        }
    };

    const runFromSession = (command: {
        atBar?: number;
        bufferPath: string;
        senderId: string;
        seq: number;
        source: string;
        trigger: QueuedTrigger;
    }) => {
        playheadRef.current.received(currentSessionKey(), command.seq);
        const absPath =
            fromSessionBufferPath(command.bufferPath) ?? command.bufferPath;
        const matching = buffers.find((b) => getBufferId(b) === absPath);
        const sourceId = matching?.id ?? absPath;
        const liveEditorSource =
            absPath === activeBufferId ? getCode() : matching?.content;
        const token = runActivity.begin();
        compilingRef.current += 1;
        void executeLocal({
            atBar: command.atBar,
            bufferId: absPath,
            code: command.source,
            filePath: isSessionUntitledPath(command.bufferPath)
                ? undefined
                : absPath,
            ...(liveEditorSource !== undefined &&
            liveEditorSource !== command.source
                ? { editorSource: liveEditorSource }
                : {}),
            senderId: command.senderId,
            sessionSeq: command.seq,
            sourceId,
            trigger: command.trigger,
        })
            .catch((err) => {
                errors.fail(getErrorMessage(err, 'Unknown error'));
            })
            .finally(() => {
                compilingRef.current -= 1;
                runActivity.end(token);
                const cancelledTo = cancelledToRef.current;
                if (
                    cancelledTo &&
                    compilingRef.current === 0 &&
                    !pendingRef.current
                ) {
                    returnTo(cancelledTo, runningRef.current);
                }
            });
    };

    /**
     * Cancel the queued update; in a session, only this user's own. Resolves
     * to what to tell the user when it stays queued.
     */
    const cancelQueuedUpdate = async (): Promise<string | null> => {
        const pending = pendingRef.current;
        const isOwn = pending
            ? !toSessionBufferPath(pending.ui.bufferId)
            : compilingOwnRef.current > 0;
        if (!isInMultiplayerSession() || isOwn) {
            await electronAPI.synthesizer.cancelQueuedUpdate();
            return null;
        }
        const outcome = await electronAPI.session.cancelQueuedRun();
        if (outcome === 'late') {
            return 'Too late to cancel: the update is about to play';
        }
        return outcome === 'none' && pendingRef.current
            ? 'You can only cancel your own updates'
            : null;
    };

    /** Show or drop the queued update's UI once `transport` reports the
     *  audio thread applied or cancelled it. */
    const settleQueuedUpdate = (transport: TransportSnapshot) => {
        const pending = pendingRef.current;
        if (!pending) {
            return;
        }
        const cancelledTo = cancelledToRef.current;
        if (transport.lastAppliedUpdateId >= pending.updateId) {
            pendingRef.current = null;
            playheadRef.current.applied(pending.sessionSeq);
            errors.clear();
            recordSlotRun(pending.slotRun);
            show(pending.ui, pending.clickMark);
            if (cancelledTo) {
                returnTo(cancelledTo, runningRef.current);
            }
        } else if (transport.lastCancelledUpdateId === pending.updateId) {
            pendingRef.current = null;
            disposePatchUi(pending.ui);
            dropSlotRun(pending.slotRun);
            setRunning(pending.previousRunning);
            if (cancelledTo) {
                returnTo(cancelledTo, pending.previousRunning);
            }
        }
    };

    const stopLocal = async () => {
        settledRef.current = true;
        cancelledToRef.current = null;
        playheadRef.current.reset();
        syncGenRef.current++;
        clearSlotRunState();
        if (pendingRef.current) {
            disposePatchUi(pendingRef.current.ui);
            dropSlotRun(pendingRef.current.slotRun);
            pendingRef.current = null;
        }
        await electronAPI.synthesizer.stop();
        setIsClockRunning(false);
        setRunning(NOT_RUNNING);
        setShownBufferId(null);
        setPatchUi((prev) => ({ ...prev, sourceId: null }));
    };

    /** Stop as this window leaves a session it joined. Its own untitled
     *  buffers come back with ids that the session's had, so the mixers let
     *  go of theirs. */
    const leaveGuestSession = () => {
        mixer.edits.buffer.set(null, null);
        return stopLocal();
    };

    const stop = async () => {
        if (isInMultiplayerSession()) {
            await electronAPI.session.playbackStop();
            return;
        }
        await stopLocal();
    };

    /** Show `value` on the running slider of module `moduleId`. */
    const setSliderValue = (moduleId: string, value: number) =>
        setPatchUi((prev) => ({
            ...prev,
            sliderDefs: withValue(prev.sliderDefs, moduleId, value),
        }));

    const setButtonValue = (moduleId: string, value: boolean) =>
        setPatchUi((prev) => ({
            ...prev,
            buttonDefs: withValue(prev.buttonDefs, moduleId, value),
        }));

    /** Follow the playing patch's file when it, or a folder holding it, moves
     *  from `oldPath` to `newPath`, or its untitled buffer when it is saved,
     *  which may be over a file that is already open. */
    const renameRunningBuffer = (oldPath: string, newPath: string) => {
        if (oldPath === newPath) {
            return;
        }
        renameSlotRunBuffer(oldPath, newPath);
        movePending(oldPath, newPath);
        mixer.edits.buffer.move(oldPath, newPath);
        setShownBufferId(
            (shown) => shown && remapPath(shown, oldPath, newPath),
        );
        setPatchUi((prev) => withPathMoved(prev, oldPath, newPath));

        const current = runningRef.current;
        const moved = withBufferMoved(current, oldPath, newPath);
        if (isUntitledId(oldPath) && moved.bufferId !== current.bufferId) {
            const target = buffers.find((b) => getBufferId(b) === newPath);
            moved.sourceId = target?.id ?? newPath;
        }
        if (
            moved.bufferId === current.bufferId &&
            moved.sourceId === current.sourceId
        ) {
            return;
        }
        setRunning(moved);
        if (current.sourceId !== null && moved.sourceId !== current.sourceId) {
            setPatchUi((prev) =>
                prev.sourceId === current.sourceId
                    ? { ...prev, sourceId: moved.sourceId }
                    : prev,
            );
        }
    };

    return {
        applySessionPlayback,
        cancelQueuedUpdate,
        getLastResult: () => lastResultRef.current,
        isClockRunning,
        leaveGuestSession,
        patchUi,
        pickUp,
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
