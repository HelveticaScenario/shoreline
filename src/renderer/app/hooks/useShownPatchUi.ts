import { useRef, useState } from 'react';
import { setInterpolationResolutions } from '../../components/monaco/moduleStateTracking';
import electronAPI from '../../electronAPI';
import type { EqPanelController } from '../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import type { MixerController } from '../../mixer/MixerController';
import type { EditorBuffer } from '../../types/editor';
import { getBufferId } from '../buffers';
import { syncControls, syncOutput, syncedModuleIds } from '../engineSync';
import { NO_PATCH_UI, type PatchUi, releaseRunningPatchUi } from '../patchUi';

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

/**
 * The patch UI on screen (sliders, buttons, panels, mixer) and the buffer it
 * shows, which follows that buffer through saves and renames.
 */
export function useShownPatchUi(
    buffers: EditorBuffer[],
    eqController: EqPanelController,
    keyframesController: KeyframesPanelController,
    mixer: MixerController,
) {
    const [shownBufferId, setShownBufferId] = useState<string | null>(null);
    const [patchUi, setPatchUi] = useState(NO_PATCH_UI);
    /** The UI on screen, whose editor decorations are released when the
     *  next one replaces it. */
    const shownRef = useRef(NO_PATCH_UI);
    /** Bumped by each show and stop, so a `getModuleParams` reply for an
     *  earlier show is ignored. */
    const syncGenRef = useRef(0);
    if (patchUi.sourceId !== null) {
        const shownBuf = buffers.find((b) => b.id === patchUi.sourceId);
        if (shownBuf && getBufferId(shownBuf) !== shownBufferId) {
            setShownBufferId(getBufferId(shownBuf));
        }
    }

    /** Show `ui`, from a run started when the mixer's track click count
     *  was `clickMark`. */
    const show = (ui: PatchUi, clickMark: number) => {
        const gen = ++syncGenRef.current;
        eqController.commit(ui.eqPanels);
        keyframesController.commit(ui.keyframesPanels);
        mixer.commit(
            ui.vuOutputs,
            ui.vuAnchors,
            ui.sourceId,
            clickMark,
            ui.bufferId,
            ui.mixerGates,
        );
        releaseRunningPatchUi(shownRef.current);
        shownRef.current = ui;
        setShownBufferId(ui.bufferId);
        setPatchUi(ui);
        if (ui.interpolationResolutions) {
            setInterpolationResolutions(ui.interpolationResolutions);
        }
        // Control edits made while the run compiled or waited for its bar are
        // in the engine but missing from `ui`.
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

    /** Shows no running patch, after a stop. */
    const showStopped = () => {
        syncGenRef.current++;
        setShownBufferId(null);
        setPatchUi((prev) => ({ ...prev, sourceId: null }));
    };

    /** Points the shown UI at a running buffer's new stable id. */
    const followSourceId = (prevSourceId: string, nextSourceId: string) =>
        setPatchUi((prev) =>
            prev.sourceId === prevSourceId
                ? { ...prev, sourceId: nextSourceId }
                : prev,
        );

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
        followSourceId,
        patchUi,
        setButtonValue,
        setSliderValue,
        show,
        showStopped,
        shownBufferId,
    };
}
