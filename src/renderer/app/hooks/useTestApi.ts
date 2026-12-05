import { useEffect, useEffectEvent } from 'react';
import electronAPI from '../../electronAPI';
import type { EqPanelController } from '../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import { executeCommand } from '../../keybindings/commands';
import { getActiveEditor } from '../../keybindings/dispatch';
import { getCommandBinding } from '../../keybindings/keymap';
import type { MixerController } from '../../mixer/MixerController';

/** Exposes `window.__TEST_API__`, which the E2E tests drive the app through. */
export function useTestApi(app: {
    eqController: EqPanelController;
    keyframesController: KeyframesPanelController;
    mixer: MixerController;
    isClockRunning: boolean;
    submit: () => Promise<void>;
    getLastResult: () => unknown;
    openEngineHealth: () => void;
    openModuleProfile: () => void;
    setMixerVisible: (visible: boolean) => void;
}): void {
    const latest = useEffectEvent(() => app);

    useEffect(() => {
        window.__TEST_API__ = {
            executePatch: () => latest().submit(),
            getAudioHealth: () => electronAPI.synthesizer.getHealth(),
            getActiveModelUri: () =>
                getActiveEditor()?.getModel()?.uri.toString() ?? null,
            getCommandBinding,
            getCursorOffset: () => {
                const editorNow = getActiveEditor();
                const model = editorNow?.getModel();
                const position = editorNow?.getPosition();
                return model && position ? model.getOffsetAt(position) : null;
            },
            getEditorValue: () => getActiveEditor()?.getValue() ?? '',
            getEqPanels: () => latest().eqController.snapshot(),
            getKeyframesPanels: () => latest().keyframesController.snapshot(),
            getLastPatchResult: () => latest().getLastResult(),
            getScopeData: () => electronAPI.synthesizer.getScopes(),
            getVuMeterData: () => electronAPI.synthesizer.getVuMeters(),
            getVuOutputs: () => latest().mixer.store.outputs,
            isClockRunning: () => latest().isClockRunning,
            newUntitledFile: () => executeCommand('shoreline.newFile'),
            openEngineHealth: () => latest().openEngineHealth(),
            openModuleProfile: () => latest().openModuleProfile(),
            setEditorValue: (code: string) => getActiveEditor()?.setValue(code),
            setMixerVisible: (visible: boolean) =>
                latest().setMixerVisible(visible),
            toggleVuMute: (key: string, codeOnly = false) =>
                latest().mixer.tracks.toggle(key, 'mute', codeOnly),
            toggleVuSolo: (key: string, codeOnly = false) =>
                latest().mixer.tracks.toggle(key, 'solo', codeOnly),
        };
        return () => {
            delete window.__TEST_API__;
        };
    }, []);
}
