import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { editor } from 'monaco-editor';
import {
    controlKey,
    extractControls,
    resolveControls,
    type CodeStyle,
    type ControlName,
    type ResolvedControls,
} from '@shoreline/lang';
import { sliderControlLockId } from '../../../shared/controlLockIds';
import { setValue } from '../../../shared/paramOps';
import type { ChangePhase } from '../../inlinePanel/gestures';
import { applyButtonChange, applyGroupCollapse } from '../buttonChange';
import { bindControls } from '../controlBinding';
import { EditGesture, gestureOn } from '../editGesture';
import { followControls } from '../followControls';
import { applySliderChange } from '../sliderChange';
import type { RunningPatchUi } from '../patchUi';
import { setPlayingModuleParam } from '../playingModuleParam';
import { syncCommittedControlIntent } from '../slotRunState';
import {
    commitSessionControl,
    isInMultiplayerSession,
    modelUriToSessionBufferPath,
    runSessionUndoRedo,
    sendSessionLiveControl,
    subscribeSessionBridge,
} from '../../session/sessionBridge';
import { modelUriToBufferId } from '../../session/sessionEditorBinding';
import { setActiveSliderFlushHandler } from '../../session/sessionControlDrag';
import { isRemotelyLocked, SliderDrags } from './sliderDrags';
import { previewSessionSlider } from './sliderPreviewWrite';

export type HistoryCommand = 'redo' | 'undo';

const NO_CONTROLS: ResolvedControls = { buttons: [], groups: [], sliders: [] };

/** How long the code rests before its controls are read again. */
const READ_DELAY_MS = 50;

interface ControlState {
    /** The buffer and code `controls` stand in. */
    bufferId: string | undefined;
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
    { bufferId, byBuffer, code }: Omit<ControlState, 'controls' | 'read'>,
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
        read,
    };
}

function readControls(
    at: Omit<ControlState, 'controls' | 'read'>,
): ControlState {
    const previous =
        at.bufferId === undefined ? undefined : at.byBuffer.get(at.bufferId);
    const controls = resolveControls(extractControls(at.code), previous);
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
) {
    const [state, setState] = useState(() =>
        readControls({ bufferId, byBuffer: new Map(), code }),
    );
    let current = state;
    if (state.bufferId !== bufferId) {
        const { byBuffer } = settled(state);
        current = readControls({ bufferId, byBuffer, code });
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

/**
 * What the control panel's gestures do: write the value into the visible
 * buffer's code and, for a bound control, into the running patch.
 */
export function useControlActions({
    views,
    controlAnchors,
    editorInstance,
    codeStyle,
    onUse,
    setSliderValue,
    setButtonValue,
}: {
    views: ReturnType<typeof useControlViews>['views'];
    /** The running patch's anchors, which each patch shown brings its own of. */
    controlAnchors: RunningPatchUi['controlAnchors'];
    editorInstance: editor.IStandaloneCodeEditor | null;
    /** How generated code is laid out. */
    codeStyle: CodeStyle;
    /** A control was used; `offset` is where its arguments start. */
    onUse: (offset: number) => void;
    setSliderValue: (moduleId: string, value: number) => void;
    setButtonValue: (moduleId: string, value: boolean) => void;
}) {
    const drag = useRef<{ key: string; edit: EditGesture } | null>(null);
    const [drags] = useState(() => new SliderDrags());
    /** Captures an active momentary `$btn` press so tab switches release it cleanly. */
    const sessionGateHold = useRef<{
        bufferPath: string | null;
        group: string[];
        label: string;
        moduleId: string;
    } | null>(null);

    const releaseHeldGate = () => {
        const held = sessionGateHold.current;
        if (!held) {
            return;
        }
        sessionGateHold.current = null;
        void setPlayingModuleParam(held.moduleId, '$signal', setValue(0));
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
        endDrag();
        drags.flushSession();
        releaseHeldGate();
    });

    const flushSessionDrag = useEffectEvent(() => {
        drags.flushSession();
    });

    const onSessionStateForLocks = useEffectEvent(() => {
        drags.onSessionState();
    });

    const cleanupOnUnmount = useEffectEvent(() => {
        drags.dispose();
    });

    useEffect(() => {
        setActiveSliderFlushHandler(() => flushSessionDrag());
        const unsubBridge = subscribeSessionBridge(() =>
            onSessionStateForLocks(),
        );
        return () => {
            setActiveSliderFlushHandler(null);
            unsubBridge();
            cleanupOnUnmount();
        };
    }, []);

    // End any slider drag or held gate whenever the visible buffer changes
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
        const slider = views.sliders.find((s) => s.callStart === callStart);
        if (!bufferPath || !slider) {
            if (!locked) {
                drags.releaseLock();
            }
            return;
        }
        const controlId = sliderControlLockId(slider.group, slider.label);
        if (!locked) {
            drags.releaseLock(controlId);
        } else if (!isRemotelyLocked(bufferPath, controlId)) {
            drags.acquireLock(bufferPath, controlId);
        }
    };

    const changeSlider = (
        callStart: number,
        newValue: number,
        phase: ChangePhase,
    ) => {
        const bufferId = modelUriToBufferId(model()?.uri);
        const bufferPath = sessionPath();
        const slider = views.sliders.find((s) => s.callStart === callStart);

        if (bufferPath) {
            // The buffer may have joined the session under a solo drag.
            endDrag();
        }
        if (
            drags.flushStaleSession(
                callStart,
                bufferPath,
                slider ? sliderControlLockId(slider.group, slider.label) : null,
            )
        ) {
            if (phase === 'commit' && (!slider || !bufferPath)) {
                return;
            }
        }

        if (slider) {
            const controlId = sliderControlLockId(slider.group, slider.label);
            if (bufferPath && isRemotelyLocked(bufferPath, controlId)) {
                if (phase === 'commit') {
                    drags.cancelSession();
                }
                return;
            }
            onUse(slider.argsStart);
            const written = bufferPath
                ? previewSessionSlider(
                      slider,
                      views.sliders,
                      newValue,
                      bufferPath,
                  )
                : applySliderChange(
                      slider,
                      views.sliders,
                      newValue,
                      slider.moduleId,
                      dragOf(slider),
                      setPlayingModuleParam,
                  );
            const isLive = slider.moduleId !== null;
            if (slider.moduleId !== null) {
                setSliderValue(slider.moduleId, written);
                syncCommittedControlIntent(bufferId, {
                    bufferPath: bufferPath ?? bufferId ?? '',
                    group: slider.group,
                    kind: 'slider',
                    label: slider.label,
                    value: written,
                });
            }
            const value = {
                bufferPath: bufferPath ?? '',
                group: slider.group,
                label: slider.label,
                value: written,
            };
            if (bufferPath && phase === 'move') {
                drags.moveSession({
                    ...value,
                    callStart,
                    controlId,
                    live: isLive,
                });
            } else if (bufferPath) {
                drags.commitSession(value, isLive, controlId);
            }
        }
        if (phase === 'commit') {
            drags.endGesture();
            endDrag();
        }
    };

    /** Gives a patch that lands under a slider held still the slider's value. */
    const onPatchShown = useEffectEvent(() => {
        const held = drags.held;
        const slider = views.sliders.find(
            ({ group, label }) =>
                sliderControlLockId(group, label) === held?.controlId,
        );
        if (held && slider && slider.moduleId !== null) {
            changeSlider(slider.callStart, held.value, 'move');
        }
    });
    useEffect(() => onPatchShown(), [controlAnchors]);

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
            setPlayingModuleParam,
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
                    codeOnly: !isLive || undefined,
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
