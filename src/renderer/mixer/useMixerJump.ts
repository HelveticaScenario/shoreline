import { useEffect, useRef } from 'react';
import { findBuffer } from '../app/bufferList';
import type { EditorBuffer } from '../types/editor';
import type { MixerController } from './MixerController';

/**
 * Tells the mixer which buffer the editor shows, and returns its jump
 * gesture: move the cursor to a track's label, first switching the editor to
 * the buffer the mixer's tracks came from.
 */
export function useMixerJump({
    mixer,
    buffers,
    visibleBufferId,
    showBuffer,
    jumpTo,
}: {
    mixer: MixerController;
    buffers: EditorBuffer[];
    /** Path identity of the buffer the editor shows. */
    visibleBufferId: string | undefined;
    /** Show the buffer with this path identity in the editor. */
    showBuffer: (bufferId: string) => void;
    /** Move the cursor to an offset in the visible buffer. */
    jumpTo: (offset: number) => void;
}): (key: string) => void {
    /** A jump waiting for the editor to show the mixer's buffer. */
    const pendingRef = useRef<string | null>(null);

    // A pending jump lands once the mixer knows the editor shows its buffer;
    // by then the editor has swapped in the buffer's model, which the label
    // anchors were placed on.
    useEffect(() => {
        mixer.edits.setVisibleBuffer(visibleBufferId);
        const key = pendingRef.current;
        if (key === null || !mixer.edits.showsTracks()) {
            return;
        }
        pendingRef.current = null;
        const offset = mixer.edits.labelOffset(key);
        if (offset !== null) {
            jumpTo(offset);
        }
    }, [visibleBufferId, mixer, jumpTo]);

    return (key: string) => {
        const offset = mixer.edits.labelOffset(key);
        if (offset !== null) {
            jumpTo(offset);
            return;
        }
        const { path } = mixer.edits.buffer;
        if (
            path !== null &&
            findBuffer(buffers, path) &&
            !mixer.edits.showsTracks()
        ) {
            pendingRef.current = key;
            showBuffer(path);
        }
    };
}
