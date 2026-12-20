import { useEffect, useState } from 'react';
import type { editor } from 'monaco-editor';
import type { CodeStyle } from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import { EqPanelController } from '../../eq/eqPanelController';
import { KeyframesPanelController } from '../../keyframes/keyframesPanelController';
import { MixerController } from '../../mixer/MixerController';
import { fetchModuleStates } from '../moduleStates';

const createEqController = () =>
    new EqPanelController({
        getModuleStates: fetchModuleStates,
        getModuleParams: electronAPI.synthesizer.getModuleParams,
        getSampleRate: () => electronAPI.synthesizer.getSampleRate(),
        setModuleParam: electronAPI.synthesizer.setModuleParam,
    });

const createKeyframesController = () =>
    new KeyframesPanelController({
        getModuleStates: fetchModuleStates,
        getModuleParams: electronAPI.synthesizer.getModuleParams,
        setModuleParam: electronAPI.synthesizer.setModuleParam,
    });

const createMixer = () =>
    new MixerController({
        setMixerMuteSolo: electronAPI.synthesizer.setMixerMuteSolo,
        setModuleParam: electronAPI.synthesizer.setModuleParam,
    });

export interface PanelControllers {
    /** Inline EQ panels of the running patch. */
    eqController: EqPanelController;
    /** Inline keyframe editors of the running patch. */
    keyframesController: KeyframesPanelController;
    mixer: MixerController;
}

/** The app's inline EQ, keyframe and mixer controllers, made once. */
export function usePanelControllers(): PanelControllers {
    const [eqController] = useState(createEqController);
    const [keyframesController] = useState(createKeyframesController);
    const [mixer] = useState(createMixer);
    return { eqController, keyframesController, mixer };
}

/**
 * Keeps the panel controllers on the patch editor and its code style, tells
 * them when the clock stops, and disposes them with the app.
 */
export function usePanelControllerSync(
    { eqController, keyframesController, mixer }: PanelControllers,
    editorInstance: editor.IStandaloneCodeEditor | null,
    codeStyle: CodeStyle,
    isClockRunning: boolean,
): void {
    useEffect(() => {
        eqController.attachEditor(editorInstance);
        keyframesController.attachEditor(editorInstance);
        mixer.edits.attachEditor(editorInstance);
    }, [eqController, keyframesController, mixer, editorInstance]);
    useEffect(() => {
        eqController.setCodeStyle(codeStyle);
        keyframesController.setCodeStyle(codeStyle);
        mixer.edits.setCodeStyle(codeStyle);
    }, [eqController, keyframesController, mixer, codeStyle]);
    useEffect(() => {
        keyframesController.setPlaying(isClockRunning);
        if (!isClockRunning) {
            eqController.onStopped();
            mixer.meters.silence();
        }
    }, [eqController, keyframesController, mixer, isClockRunning]);
    useEffect(() => () => eqController.dispose(), [eqController]);
    useEffect(() => () => keyframesController.dispose(), [keyframesController]);
}
