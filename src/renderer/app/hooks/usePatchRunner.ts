import { useEffect, useRef, useState } from 'react';
import type { QueuedTrigger } from '@modular/core';
import type { editor } from 'monaco-editor';
import type {
    DSLExecuteResult,
    TransportSnapshot,
} from '../../../shared/ipcTypes';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import { setInterpolationResolutions } from '../../components/monaco/moduleStateTracking';
import electronAPI from '../../electronAPI';
import { getActiveEditor } from '../../keybindings/dispatch';
import type { EqPanelController } from '../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import type { MixerController } from '../../mixer/MixerController';
import type { EditorBuffer } from '../../types/editor';
import { getErrorMessage } from '../../utils/errorUtils';
import { getBufferId } from '../buffers';
import {
    NO_PATCH_UI,
    type PatchUi,
    buildPatchUi,
    disposePatchUi,
    releaseRunningPatchUi,
} from '../patchUi';
import type { PatchErrors } from './usePatchErrors';

/** The buffer the running patch came from: its path identity
 *  (`getBufferId`), which every consumer compares against the active
 *  buffer's, and its stable id, which survives saves and renames. */
interface RunningBuffer {
    bufferId: string | null;
    sourceId: string | null;
}

const NOT_RUNNING: RunningBuffer = { bufferId: null, sourceId: null };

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

/** The numeric `value` in an engine param object, if present. */
function paramNumber(
    params: Record<string, object>,
    moduleId: string | null | undefined,
): number | undefined {
    if (!moduleId) {
        return undefined;
    }
    const value = (params[moduleId] as { value?: unknown } | undefined)?.value;
    return typeof value === 'number' ? value : undefined;
}

/** Module ids of every control and mixer strip whose live value can drift from
 *  a patch run's initial params while the run compiles or waits for its bar. */
function controlModuleIds(ui: PatchUi): string[] {
    const ids: string[] = [];
    for (const s of ui.sliderDefs) {
        ids.push(s.moduleId);
    }
    for (const b of ui.buttonDefs) {
        if (b.mode === 'toggle') {
            ids.push(b.moduleId);
        }
    }
    const anySolo = ui.vuOutputs.some((o) => o.solo);
    for (const o of ui.vuOutputs) {
        if (o.gain.moduleId) {
            ids.push(o.gain.moduleId);
        }
        if (o.pan?.moduleId) {
            ids.push(o.pan.moduleId);
        }
        for (const send of o.sends ?? []) {
            if (send.moduleId) {
                ids.push(send.moduleId);
            }
        }
        if (!anySolo && o.muteModuleId) {
            ids.push(o.muteModuleId);
        }
    }
    return ids;
}

/**
 * Update any mixer control on `mixer` whose current value still matches `ui`'s
 * compiled value (not touched since commit) while the engine holds another.
 */
function syncMixerFromEngine(
    ui: PatchUi,
    params: Record<string, object>,
    mixer: MixerController,
): void {
    const anySolo = ui.vuOutputs.some((o) => o.solo);
    for (const initial of ui.vuOutputs) {
        const gainVal = paramNumber(params, initial.gain.moduleId);
        const panVal = paramNumber(params, initial.pan?.moduleId);
        const muteVal = anySolo
            ? undefined
            : paramNumber(params, initial.muteModuleId);
        const sendVals = initial.sends?.map((s) =>
            paramNumber(params, s.moduleId),
        );
        const hasDiff =
            (gainVal !== undefined && gainVal !== initial.gain.value) ||
            (panVal !== undefined &&
                initial.pan !== null &&
                panVal !== initial.pan.value) ||
            (muteVal !== undefined && (muteVal === 0) !== initial.mute) ||
            Boolean(
                sendVals?.some(
                    (v, i) => v !== undefined && v !== initial.sends![i].value,
                ),
            );
        if (!hasDiff) {
            continue;
        }
        mixer.store.updateOutput(initial.key, (current): VuMeterDef => {
            let next = current;
            if (
                gainVal !== undefined &&
                current.gain.value === initial.gain.value &&
                gainVal !== current.gain.value
            ) {
                next = { ...next, gain: { ...next.gain, value: gainVal } };
            }
            if (
                panVal !== undefined &&
                initial.pan !== null &&
                next.pan !== null &&
                current.pan?.value === initial.pan.value &&
                panVal !== next.pan.value
            ) {
                next = { ...next, pan: { ...next.pan, value: panVal } };
            }
            if (
                muteVal !== undefined &&
                current.mute === initial.mute &&
                (muteVal === 0) !== current.mute
            ) {
                next = { ...next, mute: muteVal === 0 };
            }
            if (sendVals && initial.sends && next.sends) {
                let changed = false;
                const sends = next.sends.map((s, i) => {
                    const v = sendVals[i];
                    const init = initial.sends![i];
                    if (
                        v !== undefined &&
                        init &&
                        s.bus === init.bus &&
                        s.value === init.value &&
                        v !== s.value
                    ) {
                        changed = true;
                        return { ...s, value: v };
                    }
                    return s;
                });
                if (changed) {
                    next = { ...next, sends };
                }
            }
            return next;
        });
    }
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
    const [patchUi, setPatchUi] = useState(NO_PATCH_UI);
    /** The UI on screen, whose editor decorations are released when the
     *  next one replaces it. */
    const shownRef = useRef(NO_PATCH_UI);
    /** The UI of a queued update the audio thread has yet to apply, and the
     *  running buffer to point back at if the update is cancelled. */
    const pendingRef = useRef<{
        updateId: number;
        ui: PatchUi;
        previousRunning: RunningBuffer;
    } | null>(null);
    const lastResultRef = useRef<DSLExecuteResult | null>(null);
    /** Bumped on each show/stop so an older engine-param read cannot apply. */
    const syncGenRef = useRef(0);
    const runningRef = useRef(running);
    useEffect(() => {
        runningRef.current = running;
    }, [running]);

    // Saving an untitled buffer or renaming a file changes the running
    // buffer's path identity, which follows it here. An untitled buffer's
    // path identity is its id, which a new untitled buffer reuses, so once
    // the running one closes no buffer holds the running patch; a closed
    // file keeps its path, and shows as running when it is opened again.
    if (running.sourceId !== null) {
        const buffer = buffers.find((b) => b.id === running.sourceId);
        if (buffer && getBufferId(buffer) !== running.bufferId) {
            setRunning({ ...running, bufferId: getBufferId(buffer) });
        } else if (!buffer && running.bufferId === running.sourceId) {
            setRunning(NOT_RUNNING);
        }
    }

    const show = (ui: PatchUi) => {
        const gen = ++syncGenRef.current;
        eqController.commit(ui.eqPanels);
        keyframesController.commit(ui.keyframesPanels);
        mixer.commit(ui.vuOutputs, ui.vuAnchors, ui.sourceId);
        releaseRunningPatchUi(shownRef.current);
        shownRef.current = ui;
        setPatchUi(ui);
        if (ui.interpolationResolutions) {
            setInterpolationResolutions(ui.interpolationResolutions);
        }
        const ids = controlModuleIds(ui);
        const getModuleParams = electronAPI.synthesizer.getModuleParams;
        if (ids.length > 0 && typeof getModuleParams === 'function') {
            void getModuleParams(ids)
                .then((params) => {
                    if (syncGenRef.current !== gen) {
                        return;
                    }
                    syncMixerFromEngine(ui, params, mixer);
                    const hasControlDiff =
                        ui.sliderDefs.some((s) => {
                            const v = paramNumber(params, s.moduleId);
                            return v !== undefined && v !== s.value;
                        }) ||
                        ui.buttonDefs.some((b) => {
                            const v =
                                b.mode === 'toggle'
                                    ? paramNumber(params, b.moduleId)
                                    : undefined;
                            return v !== undefined && v > 0 !== b.value;
                        });
                    if (!hasControlDiff) {
                        return;
                    }
                    setPatchUi((prev) => {
                        let changed = false;
                        const sliderDefs = prev.sliderDefs.map((s, i) => {
                            const init = ui.sliderDefs[i];
                            const v = paramNumber(params, s.moduleId);
                            if (
                                init &&
                                s.moduleId === init.moduleId &&
                                s.value === init.value &&
                                v !== undefined &&
                                v !== s.value
                            ) {
                                changed = true;
                                return { ...s, value: v };
                            }
                            return s;
                        });
                        const buttonDefs = prev.buttonDefs.map((b, i) => {
                            const init = ui.buttonDefs[i];
                            const v =
                                b.mode === 'toggle'
                                    ? paramNumber(params, b.moduleId)
                                    : undefined;
                            if (
                                init &&
                                b.moduleId === init.moduleId &&
                                b.value === init.value &&
                                v !== undefined &&
                                v > 0 !== b.value
                            ) {
                                changed = true;
                                return { ...b, value: v > 0 };
                            }
                            return b;
                        });
                        return changed
                            ? { ...prev, buttonDefs, sliderDefs }
                            : prev;
                    });
                })
                .catch(() => {});
        }
    };

    const run = async (trigger?: QueuedTrigger) => {
        if (!activeBufferId) {
            return;
        }
        const code = getCode();
        const sourceId = activeSourceId ?? null;
        const model = getActiveEditor()?.getModel();
        if (model) {
            reportClosing(model);
        }
        const result = await electronAPI.executeDSL({
            source: code,
            sourceId: sourceId ?? undefined,
            trigger,
            uri: model?.uri.toString(),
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
        // buffer; the patch that plays is the one that update would replace.
        const previousRunning =
            pendingRef.current?.previousRunning ?? runningRef.current;
        setIsClockRunning(true);
        setRunning({ bufferId: activeBufferId, sourceId });
        errors.clear();

        // Read at call time, so a run started as the editor mounts still
        // decorates it.
        const editorNow = getActiveEditor();
        const ui = buildPatchUi(
            result,
            editorNow,
            eqController,
            keyframesController,
            activeBufferId,
            sourceId,
        );
        // A queued update that was never applied gives way to this one.
        disposePatchUi(pendingRef.current?.ui ?? null);
        const queued = trigger === 'NextBar' || trigger === 'NextBeat';
        if (queued && result.updateId != null) {
            // The running patch's decorations stay until the update
            // applies, so its view zones keep working meanwhile.
            pendingRef.current = {
                previousRunning,
                ui,
                updateId: result.updateId,
            };
        } else {
            pendingRef.current = null;
            show(ui);
        }
    };

    const submit = (trigger?: QueuedTrigger) =>
        run(trigger).catch((err) => {
            errors.fail(getErrorMessage(err, 'Unknown error'));
        });

    /** Show or drop the queued update's UI once `transport` reports the
     *  audio thread applied or cancelled it. */
    const settleQueuedUpdate = (transport: TransportSnapshot) => {
        const pending = pendingRef.current;
        if (!pending) {
            return;
        }
        if (transport.lastAppliedUpdateId >= pending.updateId) {
            pendingRef.current = null;
            show(pending.ui);
        } else if (transport.lastCancelledUpdateId === pending.updateId) {
            pendingRef.current = null;
            disposePatchUi(pending.ui);
            setRunning(pending.previousRunning);
        }
    };

    const stop = async () => {
        syncGenRef.current++;
        await electronAPI.synthesizer.stop();
        setIsClockRunning(false);
        setRunning(NOT_RUNNING);
        setPatchUi((prev) => ({ ...prev, sourceId: null }));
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

    return {
        getLastResult: () => lastResultRef.current,
        isClockRunning,
        patchUi,
        runningBufferId: running.bufferId,
        setButtonValue,
        setSliderValue,
        settleQueuedUpdate,
        stop,
        submit,
    };
}
