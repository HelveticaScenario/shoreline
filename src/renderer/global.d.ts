/// <reference types="vite/client" />

/**
 * Global type declarations for Electron IPC API
 */

import type { ElectronAPI } from '../preload/preload';

interface TestAPI {
    getEditorValue: () => string;
    /** The cursor's offset in the editor's text, or null with no model. */
    getCursorOffset: () => number | null;
    setEditorValue: (code: string) => void;
    /** Runs the active buffer and resolves once the run settles. A run that
     *  is cancelled, or finds no buffer, leaves the last result in place. */
    executePatch: () => Promise<void>;
    getLastPatchResult: () => any;
    getScopeData: () => Promise<any>;
    getVuMeterData: () => Promise<any>;
    getVuOutputs: () => any[];
    getEqPanels: () => {
        key: string;
        lists: import('./eq/eqPanelModel').EqSectionView[][];
        perLane: boolean;
        visible: boolean;
    }[];
    getKeyframesPanels: () => ReturnType<
        import('./keyframes/keyframesPanelController').KeyframesPanelController['snapshot']
    >;
    getAudioHealth: () => Promise<any>;
    /** A command's installed key binding; none before the keymap loads. */
    getCommandBinding: (commandId: string) => string | undefined;
    /** The active editor's model, or null with none. */
    getActiveModelUri: () => string | null;
    isClockRunning: () => boolean;
    newUntitledFile: () => void;
    openEngineHealth: () => void;
    openModuleProfile: () => void;
    setMixerVisible: (visible: boolean) => void;
    toggleVuMute: (key: string, codeOnly?: boolean) => void;
    toggleVuSolo: (key: string, codeOnly?: boolean) => void;
}

declare global {
    interface Window {
        electronAPI: ElectronAPI;
        __TEST_API__?: TestAPI;
    }
}

export {};
