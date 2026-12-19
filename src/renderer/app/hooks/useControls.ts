import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { editor } from 'monaco-editor';
import {
    controlKey,
    dialectForPath,
    extractControls,
    resolveControls,
    type CodeStyle,
    type ControlName,
    type PatchDialect,
    type ResolvedControls,
} from '@shoreline/lang';
import { sliderControlLockId } from '../../../shared/controlLockIds';
import { sliderLiteral } from '../../../shared/dsl/sliderLiteral';
import { setValue } from '../../../shared/paramOps';
import electronAPI from '../../electronAPI';
import type { ChangePhase } from '../../inlinePanel/gestures';
import { applyButtonChange, applyGroupCollapse } from '../buttonChange';
import { bindControls } from '../controlBinding';
import { findControlLiteralEdit } from '../controlLiteral';
import { EditGesture, gestureOn } from '../editGesture';
import { followControls } from '../followControls';
import type { RunningPatchUi } from '../patchUi';
import { applySliderChange } from '../sliderChange';
import { syncCommittedControlIntent } from '../slotRunState';
import {
    applySessionCodePreview,
    clearLocalControlsDiverged,
    commitSessionControl,
    fromSessionBufferPath,
    getRemoteControlLock,
    getSessionBridgeState,
    getSessionModelText,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    modelUriToBufferId,
    modelUriToSessionBufferPath,
    resyncSessionModel,
    runSessionUndoRedo,
    sendSessionLiveControl,
    setActiveSliderFlushHandler,
    setControlDragActive,
    setSessionApplyingRemote,
    setSessionControlLock,
    subscribeRemoteBufferUpdate,
    subscribeSessionBridge,
    syncLocalPreviewToYjs,
} from '../../session/sessionBridge';

export type HistoryCommand = 'redo' | 'undo';

const NO_CONTROLS: ResolvedControls = { buttons: [], groups: [], sliders: [] };

/** How long the code rests before its controls are read again. */
const READ_DELAY_MS = 50;
/** Minimum interval between live best-effort slider updates streamed to peers (~30 Hz). */
const LIVE_SLIDER_THROTTLE_MS = 33;

interface ControlState {
    /** The buffer, dialect, and code `controls` stand in. */
    bufferId: string | undefined;
    dialect: PatchDialect;
    code: string;
    controls: ResolvedControls;
    /** True once `code` itself was read; until then `controls` are those of
     *  earlier code, moved along with its edits. */
    read: boolean;
    /** Last resolved controls per buffer, so a control whose arguments are
     *  mid-edit keeps showing its last valid state instead of vanishing. */
    byBuffer: ReadonlyMap<string, ResolvedControls>;
}

function controlState(
    {
        bufferId,
        byBuffer,
        code,
        dialect,
    }: Omit<ControlState, 'controls' | 'read'>,
    controls: ResolvedControls,
    read: boolean,
): ControlState {
    return {
        bufferId,
        byBuffer:
            bufferId === undefined
                ? byBuffer
                : new Map(byBuffer).set(bufferId, controls),
        code,
        controls,
        dialect,
        read,
    };
}

function readControls(
    at: Omit<ControlState, 'controls' | 'read'>,
): ControlState {
    const previous =
        at.bufferId === undefined ? undefined : at.byBuffer.get(at.bufferId);
    const controls = resolveControls(
        extractControls(at.code, at.dialect),
        previous,
    );
    return controlState(at, controls, true);
}

const settled = (state: ControlState) =>
    state.read ? state : readControls(state);

/**
 * The visible buffer's controls, read from its code and bound to the running
 * patch's controls while the visible buffer is the running one. The code is
 * read once it has rested; meanwhile the controls follow its edits, so their
 * call offsets always address the live editor document. An edit they cannot
 * follow is read at once.
 */
export function useControlViews(
    bufferId: string | undefined,
    code: string,
    patchUi: RunningPatchUi,
    dialect: PatchDialect = 'sl',
) {
    const [state, setState] = useState(() =>
        readControls({ bufferId, byBuffer: new Map(), code, dialect }),
    );
    let current = state;
    if (state.bufferId !== bufferId || state.dialect !== dialect) {
        const { byBuffer } = settled(state);
        current = readControls({ bufferId, byBuffer, code, dialect });
        setState(current);
    } else if (state.code !== code) {
        const at = { ...state, code };
        const followed = followControls(state.controls, state.code, code);
        current = followed
            ? controlState(at, followed, false)
            : readControls(at);
        setState(current);
    }

    const { read } = current;
    useEffect(() => {
        if (read) {
            return;
        }
        const timer = setTimeout(() => setState(settled), READ_DELAY_MS);
        return () => clearTimeout(timer);
    }, [bufferId, code, read]);

    /** `controls` of buffer `ofBuffer`, bound to the running patch's when
     *  that buffer is the one it was evaluated from. */
    const bind = (controls: ResolvedControls, ofBuffer: string | undefined) =>
        bindControls(
            controls,
            patchUi.sliderDefs,
            patchUi.buttonDefs,
            ofBuffer !== undefined && ofBuffer === patchUi.sourceId,
            (moduleId) => patchUi.controlAnchors?.offsetOf(moduleId) ?? null,
        );

    return {
        /** The bound controls of another buffer, as last resolved. */
        bindBuffer: (ofBuffer: string) =>
            bind(current.byBuffer.get(ofBuffer) ?? NO_CONTROLS, ofBuffer),
        groups: current.controls.groups,
        views: {
            ...bind(current.controls, bufferId),
            groups: current.controls.groups,
        },
    };
}

function withLocalSessionPreview<T>(fn: () => T): T {
    setSessionApplyingRemote(true);
    try {
        return fn();
    } finally {
        setSessionApplyingRemote(false);
    }
}

/**
 * What the control panel's gestures do: write the value into the visible
 * buffer's code and, for a bound control, into the running patch.
 */
export function useControlActions({
    views,
    editorInstance,
    codeStyle,
    onUse,
    setSliderValue,
    setButtonValue,
}: {
    views: ReturnType<typeof useControlViews>['views'];
    editorInstance: editor.IStandaloneCodeEditor | null;
    /** How generated code is laid out. */
    codeStyle: CodeStyle;
    /** A control was used; `offset` is where its arguments start. */
    onUse: (offset: number) => void;
    setSliderValue: (moduleId: string, value: number) => void;
    setButtonValue: (moduleId: string, value: boolean) => void;
}) {
    const drag = useRef<{ key: string; edit: EditGesture } | null>(null);
    /** Captures an active solo slider drag preview so tab switches / patch runs commit it once. */
    const soloSliderDrag = useRef<{
        bufferId: string;
        callStart: number;
    } | null>(null);
    /** Captures the originating session slider during a drag so an unmount
     *  commit triggered by switching tabs still targets the right buffer. */
    const sessionSliderDrag = useRef<{
        bufferPath: string;
        callStart: number;
        controlId: string;
        group: string[];
        label: string;
        live: boolean;
        value: number;
    } | null>(null);
    /** Active control lock currently held by this user in a session. */
    const activeSliderLock = useRef<{
        bufferPath: string;
        controlId: string;
    } | null>(null);
    /** Leading+trailing throttle state for live mid-drag slider streaming. */
    const liveSliderThrottle = useRef<{
        lastSentAt: number;
        pending: {
            bufferPath: string;
            group: string[];
            label: string;
            value: number;
        } | null;
        timer: ReturnType<typeof setTimeout> | null;
    }>({ lastSentAt: 0, pending: null, timer: null });
    /** Captures an active momentary `$btn` press so tab switches release it cleanly. */
    const sessionGateHold = useRef<{
        bufferPath: string | null;
        group: string[];
        label: string;
        moduleId: string;
    } | null>(null);

    const clearLiveSliderThrottle = () => {
        const throttle = liveSliderThrottle.current;
        if (throttle.timer !== null) {
            clearTimeout(throttle.timer);
            throttle.timer = null;
        }
        throttle.pending = null;
    };

    const queueLiveSliderSend = (
        bufferPath: string,
        group: string[],
        label: string,
        value: number,
    ) => {
        const throttle = liveSliderThrottle.current;
        const now = Date.now();
        const elapsed = now - throttle.lastSentAt;
        if (elapsed >= LIVE_SLIDER_THROTTLE_MS && throttle.timer === null) {
            throttle.lastSentAt = now;
            throttle.pending = null;
            sendSessionLiveControl({
                bufferPath,
                group,
                kind: 'slider',
                label,
                live: true,
                value,
            });
            return;
        }
        throttle.pending = { bufferPath, group, label, value };
        if (throttle.timer === null) {
            const wait = Math.max(1, LIVE_SLIDER_THROTTLE_MS - elapsed);
            throttle.timer = setTimeout(() => {
                throttle.timer = null;
                const pending = throttle.pending;
                throttle.pending = null;
                if (!pending || !isInMultiplayerSession()) {
                    return;
                }
                throttle.lastSentAt = Date.now();
                sendSessionLiveControl({
                    bufferPath: pending.bufferPath,
                    group: pending.group,
                    kind: 'slider',
                    label: pending.label,
                    live: true,
                    value: pending.value,
                });
            }, wait);
        }
    };

    const acquireSliderLock = (bufferPath: string, controlId: string) => {
        const current = activeSliderLock.current;
        if (
            current &&
            current.bufferPath === bufferPath &&
            current.controlId === controlId
        ) {
            return;
        }
        if (current) {
            setSessionControlLock(current.bufferPath, current.controlId, false);
        }
        activeSliderLock.current = { bufferPath, controlId };
        setSessionControlLock(bufferPath, controlId, true);
    };

    const releaseSliderLock = (controlId?: string) => {
        const current = activeSliderLock.current;
        if (!current) {
            return;
        }
        if (controlId !== undefined && current.controlId !== controlId) {
            return;
        }
        activeSliderLock.current = null;
        setSessionControlLock(current.bufferPath, current.controlId, false);
    };

    const cancelSessionSliderDrag = () => {
        clearLiveSliderThrottle();
        const active = sessionSliderDrag.current;
        if (!active) {
            return;
        }
        sessionSliderDrag.current = null;
        setControlDragActive(false);
        clearLocalControlsDiverged();
        endDrag();
        resyncSessionModel(active.bufferPath);
    };

    const flushSoloSliderDrag = () => {
        const active = soloSliderDrag.current;
        if (!active) {
            return;
        }
        soloSliderDrag.current = null;
        syncLocalPreviewToYjs(active.bufferId);
    };

    const flushSessionSliderDrag = () => {
        clearLiveSliderThrottle();
        const active = sessionSliderDrag.current;
        if (!active) {
            releaseSliderLock();
            return;
        }
        sessionSliderDrag.current = null;
        setControlDragActive(false);
        if (active.live && isInMultiplayerSession()) {
            sendSessionLiveControl({
                bufferPath: active.bufferPath,
                group: active.group,
                kind: 'slider',
                label: active.label,
                live: false,
                value: active.value,
            });
            clearLocalControlsDiverged();
        }
        const synced = syncLocalPreviewToYjs(active.bufferPath);
        if (!synced && isInMultiplayerSession()) {
            void commitSessionControl({
                bufferPath: active.bufferPath,
                codeOnly: !active.live || undefined,
                group: active.group,
                kind: 'slider',
                label: active.label,
                value: active.value,
            }).then((res) => {
                if (!res.applied) {
                    resyncSessionModel(active.bufferPath);
                }
            });
        }
        releaseSliderLock(active.controlId);
    };

    const releaseHeldGate = () => {
        const held = sessionGateHold.current;
        if (!held) {
            return;
        }
        sessionGateHold.current = null;
        void electronAPI.synthesizer.setModuleParam(
            held.moduleId,
            '$signal',
            setValue(0),
        );
        setButtonValue(held.moduleId, false);
        if (held.bufferPath) {
            sendSessionLiveControl({
                bufferPath: held.bufferPath,
                group: held.group,
                kind: 'button',
                label: held.label,
                mode: 'gate',
                pressed: false,
            });
        }
    };

    const endDrag = () => {
        drag.current?.edit.end();
        drag.current = null;
    };

    const onModelChanged = useEffectEvent(() => {
        flushSoloSliderDrag();
        flushSessionSliderDrag();
        releaseHeldGate();
    });

    const onRemoteUpdateDuringDrag = useEffectEvent((bufferId: string) => {
        const active = sessionSliderDrag.current;
        if (!active) {
            return;
        }
        const activeAbs = fromSessionBufferPath(active.bufferPath);
        if (bufferId !== activeAbs && bufferId !== active.bufferPath) {
            return;
        }
        // A remote peer edited the buffer while this slider drag preview was
        // active: drop the stale EditGesture range so the next move re-parses
        // the updated literal offset cleanly instead of using stale offsets.
        endDrag();
    });

    const flushDragRef = useEffectEvent(() => {
        flushSoloSliderDrag();
        flushSessionSliderDrag();
        endDrag();
    });

    const onSessionStateForLocks = useEffectEvent(() => {
        const { snapshot } = getSessionBridgeState();
        const active = sessionSliderDrag.current;
        if (active) {
            const remoteLock = getRemoteControlLock(
                snapshot,
                active.bufferPath,
                active.controlId,
            );
            if (remoteLock) {
                // Another peer won the lock race on the Host: cancel our local
                // preview cleanly without committing or releasing their lock.
                if (
                    activeSliderLock.current?.controlId === active.controlId &&
                    activeSliderLock.current.bufferPath === active.bufferPath
                ) {
                    activeSliderLock.current = null;
                }
                cancelSessionSliderDrag();
            }
        }
        if (snapshot.status !== 'connected') {
            clearLiveSliderThrottle();
            activeSliderLock.current = null;
        }
    });

    const cleanupOnUnmount = useEffectEvent(() => {
        clearLiveSliderThrottle();
        releaseSliderLock();
    });

    useEffect(() => {
        setActiveSliderFlushHandler(() => flushDragRef());
        const unsubRemote = subscribeRemoteBufferUpdate((bufId) =>
            onRemoteUpdateDuringDrag(bufId),
        );
        const unsubBridge = subscribeSessionBridge(() =>
            onSessionStateForLocks(),
        );
        return () => {
            setActiveSliderFlushHandler(null);
            unsubRemote();
            unsubBridge();
            cleanupOnUnmount();
        };
    }, []);

    // Flush any active session drag or held gate whenever the visible buffer changes
    // (covers tabs that declare a control with the same label and reuse the component).
    useEffect(() => {
        if (
            !editorInstance ||
            typeof editorInstance.onDidChangeModel !== 'function'
        ) {
            return;
        }
        const sub = editorInstance.onDidChangeModel(() => {
            onModelChanged();
        });
        return () => sub.dispose();
    }, [editorInstance]);

    // The panel only shows the visible buffer's controls, so it writes to
    // the editor's model.
    const model = () => editorInstance?.getModel() ?? null;

    const newGesture = () => {
        const textModel = model();
        return textModel && new EditGesture(textModel);
    };

    /** The gesture dragging `slider`, which starts with its first change. */
    const dragOf = (slider: ControlName): EditGesture | null => {
        const key = controlKey(slider);
        const textModel = model();
        if (!textModel || drag.current?.key !== key) {
            endDrag();
        }
        if (!textModel) {
            return null;
        }
        const edit = gestureOn(drag.current?.edit ?? null, textModel);
        drag.current = { edit, key };
        return edit;
    };

    const sessionPath = () =>
        isInMultiplayerSession()
            ? modelUriToSessionBufferPath(model()?.uri)
            : null;

    const setSliderLock = (callStart: number, locked: boolean) => {
        const bufferPath = sessionPath();
        if (!bufferPath) {
            if (!locked) {
                releaseSliderLock();
            }
            return;
        }
        const slider = views.sliders.find((s) => s.callStart === callStart);
        if (!slider) {
            if (!locked) {
                releaseSliderLock();
            }
            return;
        }
        const controlId = sliderControlLockId(slider.group, slider.label);
        if (locked) {
            const remoteLock = getRemoteControlLock(
                getSessionBridgeState().snapshot,
                bufferPath,
                controlId,
            );
            if (remoteLock) {
                return;
            }
            acquireSliderLock(bufferPath, controlId);
        } else {
            releaseSliderLock(controlId);
        }
    };

    const changeSlider = (
        callStart: number,
        newValue: number,
        phase: ChangePhase,
    ) => {
        const textModel = model();
        const bufferId = modelUriToBufferId(textModel?.uri);
        const bufferPath = sessionPath();
        const slider = views.sliders.find((s) => s.callStart === callStart);
        const activeSessionDrag = sessionSliderDrag.current;
        const activeSoloDrag = soloSliderDrag.current;

        if (
            activeSoloDrag &&
            (activeSoloDrag.callStart !== callStart ||
                activeSoloDrag.bufferId !== bufferId ||
                bufferPath !== null)
        ) {
            flushSoloSliderDrag();
        }

        if (
            activeSessionDrag &&
            (activeSessionDrag.callStart !== callStart ||
                activeSessionDrag.bufferPath !== bufferPath)
        ) {
            flushSessionSliderDrag();
            endDrag();
            if (phase === 'commit' && (!slider || !bufferPath)) {
                return;
            }
        }

        if (slider) {
            const controlId = sliderControlLockId(slider.group, slider.label);
            if (
                bufferPath &&
                getRemoteControlLock(
                    getSessionBridgeState().snapshot,
                    bufferPath,
                    controlId,
                )
            ) {
                if (phase === 'commit') {
                    cancelSessionSliderDrag();
                }
                return;
            }
            onUse(slider.argsStart);
            const previewTarget = bufferPath ?? bufferId;
            const modelText =
                previewTarget !== null
                    ? getSessionModelText(previewTarget)
                    : null;
            const previewEdit =
                modelText !== null
                    ? findControlLiteralEdit(
                          modelText,
                          dialectForPath(
                              textModel?.uri?.toString() ??
                                  previewTarget ??
                                  undefined,
                          ),
                          'sliders',
                          slider,
                          views.sliders,
                          (quote) =>
                              sliderLiteral(slider.unit, newValue, quote).text,
                      )
                    : null;
            let written: number;
            let usedPreview = false;
            if (
                previewTarget !== null &&
                modelText !== null &&
                (previewEdit === null ||
                    applySessionCodePreview(previewTarget, [previewEdit]))
            ) {
                usedPreview = true;
                written = sliderLiteral(slider.unit, newValue, "'").volts;
                if (slider.moduleId !== null) {
                    void electronAPI.synthesizer.setModuleParam(
                        slider.moduleId,
                        '_smoothControl',
                        setValue(written),
                    );
                }
            } else {
                const runWrite = () =>
                    applySliderChange(
                        slider,
                        views.sliders,
                        newValue,
                        slider.moduleId,
                        dragOf(slider),
                        electronAPI.synthesizer.setModuleParam,
                    );
                written = bufferPath
                    ? withLocalSessionPreview(runWrite)
                    : runWrite();
            }
            const isLive = slider.moduleId !== null;
            if (slider.moduleId !== null) {
                setSliderValue(slider.moduleId, written);
                syncCommittedControlIntent(bufferId, {
                    bufferPath: previewTarget ?? '',
                    group: slider.group,
                    kind: 'slider',
                    label: slider.label,
                    value: written,
                });
                if (bufferPath && phase === 'move') {
                    markLocalControlsDiverged();
                }
            }
            if (bufferPath) {
                if (phase === 'move') {
                    acquireSliderLock(bufferPath, controlId);
                    if (!sessionSliderDrag.current) {
                        setControlDragActive(true);
                    }
                    sessionSliderDrag.current = {
                        bufferPath,
                        callStart,
                        controlId,
                        group: slider.group,
                        label: slider.label,
                        live: isLive,
                        value: written,
                    };
                    if (isLive) {
                        queueLiveSliderSend(
                            bufferPath,
                            slider.group,
                            slider.label,
                            written,
                        );
                    }
                } else {
                    clearLiveSliderThrottle();
                    if (sessionSliderDrag.current) {
                        sessionSliderDrag.current = null;
                        setControlDragActive(false);
                    }
                    if (isLive) {
                        sendSessionLiveControl({
                            bufferPath,
                            group: slider.group,
                            kind: 'slider',
                            label: slider.label,
                            live: false,
                            value: written,
                        });
                        clearLocalControlsDiverged();
                    }
                    const synced = syncLocalPreviewToYjs(bufferPath);
                    if (!synced) {
                        void commitSessionControl({
                            bufferPath,
                            codeOnly: !isLive || undefined,
                            group: slider.group,
                            kind: 'slider',
                            label: slider.label,
                            value: written,
                        }).then((res) => {
                            if (!res.applied) {
                                resyncSessionModel(bufferPath);
                            }
                        });
                    }
                    releaseSliderLock(controlId);
                }
            } else if (usedPreview && bufferId) {
                if (phase === 'move') {
                    soloSliderDrag.current = { bufferId, callStart };
                } else {
                    soloSliderDrag.current = null;
                    syncLocalPreviewToYjs(bufferId);
                }
            }
        }
        if (phase === 'commit') {
            clearLiveSliderThrottle();
            if (sessionSliderDrag.current) {
                sessionSliderDrag.current = null;
                setControlDragActive(false);
            }
            soloSliderDrag.current = null;
            releaseSliderLock();
            endDrag();
        }
    };

    const changeButton = (callStart: number, pressed: boolean) => {
        const button = views.buttons.find((b) => b.callStart === callStart);
        if (!button) {
            if (!pressed) {
                releaseHeldGate();
            }
            return;
        }
        if (pressed || button.mode === 'toggle') {
            onUse(button.argsStart);
        }
        const bufferPath = sessionPath();
        const edit = bufferPath ? null : newGesture();
        applyButtonChange(
            button,
            views.buttons,
            pressed,
            button.moduleId,
            edit,
            electronAPI.synthesizer.setModuleParam,
        );
        edit?.end();
        const isLive = button.moduleId !== null;
        if (button.moduleId !== null) {
            setButtonValue(button.moduleId, pressed);
            if (button.mode === 'toggle') {
                const bufferId = modelUriToBufferId(model()?.uri);
                syncCommittedControlIntent(bufferId, {
                    bufferPath: bufferPath ?? bufferId ?? '',
                    group: button.group,
                    kind: 'button',
                    label: button.label,
                    pressed,
                });
            }
            if (button.mode === 'gate') {
                sessionGateHold.current = pressed
                    ? {
                          bufferPath,
                          group: button.group,
                          label: button.label,
                          moduleId: button.moduleId,
                      }
                    : null;
            }
        }
        if (bufferPath) {
            if (button.mode === 'toggle') {
                void commitSessionControl({
                    bufferPath,
                    group: button.group,
                    kind: 'button',
                    label: button.label,
                    pressed,
                });
            }
            if (isLive) {
                sendSessionLiveControl({
                    bufferPath,
                    group: button.group,
                    kind: 'button',
                    label: button.label,
                    mode: button.mode,
                    pressed,
                });
            }
        }
    };

    const toggleGroup = (group: ControlName, collapsed: boolean) => {
        const bufferPath = sessionPath();
        if (bufferPath) {
            void commitSessionControl({
                bufferPath,
                collapsed,
                group: group.group,
                kind: 'groupCollapse',
                label: group.label,
            });
            return;
        }
        const edit = newGesture();
        if (edit) {
            applyGroupCollapse(group, views.groups, collapsed, edit, codeStyle);
            edit.end();
        }
    };

    const jumpTo = (offset: number) => {
        const textModel = model();
        if (!editorInstance || !textModel) {
            return;
        }
        const position = textModel.getPositionAt(offset);
        editorInstance.setPosition(position);
        editorInstance.revealPositionInCenterIfOutsideViewport(position);
        editorInstance.focus();
    };

    /** Undo or redo in the editor, which takes the focus so that its own keys
     *  go on from there. */
    const runHistory = (command: HistoryCommand) => {
        editorInstance?.focus();
        if (runSessionUndoRedo(command)) {
            return;
        }
        editorInstance?.trigger('shoreline.controls', command, null);
    };

    return {
        changeButton,
        changeSlider,
        jumpTo,
        runHistory,
        setSliderLock,
        toggleGroup,
    };
}
