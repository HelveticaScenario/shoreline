import type { PointerEvent, RefObject } from 'react';
import type { HistoryCommand } from '../app/hooks/useControls';
import { useSurfaceCommands } from '../keybindings/surfaceCommands';
import type { MixerController } from '../mixer/MixerController';
import { useJumpModifier } from './controlPanel/controlChrome';

/** What the audio and the video mixer's panels take. */
export interface MixerPanelProps {
    mixer: MixerController;
    /** Undo or redo in the editor. */
    onHistory: (command: HistoryCommand) => void;
    /** Ctrl/Cmd-click on a strip's name: move the cursor to its label. */
    onJump: (key: string) => void;
}

/**
 * Runs undo and redo while the focus is in the mixer panel `panelRef` holds.
 * The returned props belong on that element; with them its strips' names light
 * up under the pointer while Ctrl/Cmd is held.
 */
export function useMixerPanel(
    panelRef: RefObject<HTMLElement | null>,
    { mixer, onHistory }: Pick<MixerPanelProps, 'mixer' | 'onHistory'>,
): {
    /** A class name while Ctrl/Cmd is held, else empty. */
    jumpClass: string;
    onPointerMove: (e: PointerEvent) => void;
} {
    const { armed, onPointerMove } = useJumpModifier();
    // A focused control keeps the keys from the editor. The commands act on
    // the code the controls write to, which the editor may not show.
    const runHistory = (command: HistoryCommand) => {
        if (mixer.edits.showsTracks()) {
            onHistory(command);
        } else {
            mixer.edits.runHistoryUnseen(command);
        }
        return true;
    };
    useSurfaceCommands(panelRef, {
        redo: () => runHistory('redo'),
        undo: () => runHistory('undo'),
    });
    return { jumpClass: armed ? 'jump-armed' : '', onPointerMove };
}
