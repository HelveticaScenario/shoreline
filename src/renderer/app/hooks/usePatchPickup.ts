import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { editor } from 'monaco-editor';
import { type RunBuffer, readRunBuffers } from '../runBuffers';
import { editorShowing } from './usePatchRunner';

/**
 * Picks the playing patch back up in a window that reloaded, since the engine
 * plays on through a reload: opens the patch's buffer, and calls `pickUp`
 * once the editor shows it, or at once when it cannot be shown.
 */
export function usePatchPickup({
    activeBufferId,
    editorInstance,
    isReady,
    openBuffer,
    pickUp,
}: {
    activeBufferId: string | undefined;
    editorInstance: editor.IStandaloneCodeEditor | null;
    /** Whether the window knows its workspace and session. */
    isReady: boolean;
    openBuffer: (buffer: RunBuffer) => Promise<void>;
    pickUp: (buffers: readonly RunBuffer[]) => Promise<void>;
}): void {
    const [runBuffers] = useState(readRunBuffers);
    const [playing] = runBuffers;
    const [isOpened, setIsOpened] = useState(false);
    const isPickedUpRef = useRef(false);

    const open = useEffectEvent(() => openBuffer(playing));
    useEffect(() => {
        if (isReady && playing) {
            open()
                .catch(() => {})
                .finally(() => setIsOpened(true));
        }
    }, [isReady, playing]);

    const pickUpOnce = useEffectEvent(() => {
        if (isPickedUpRef.current) {
            return;
        }
        isPickedUpRef.current = true;
        void pickUp(runBuffers).catch((err: unknown) => {
            console.error('Failed to pick up the playing patch:', err);
        });
    });
    useEffect(() => {
        if (!isOpened) {
            return;
        }
        if (
            activeBufferId !== playing.bufferId ||
            editorShowing(playing.bufferId)
        ) {
            pickUpOnce();
            return;
        }
        const changed = editorInstance?.onDidChangeModel(() => {
            if (editorShowing(playing.bufferId)) {
                pickUpOnce();
            }
        });
        return () => changed?.dispose();
    }, [activeBufferId, editorInstance, isOpened, playing]);
}
