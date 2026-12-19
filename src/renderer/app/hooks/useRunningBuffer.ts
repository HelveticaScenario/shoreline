import { useEffect, useRef, useState } from 'react';
import type { MixerController } from '../../mixer/MixerController';
import type { EditorBuffer } from '../../types/editor';
import { getBufferId } from '../buffers';
import { NOT_RUNNING } from '../pendingRuns';
import { renameSlotRunBuffer } from '../slotRunState';

const UNTITLED_SOURCE_ID_RE = /^untitled-\d+$/;

/**
 * The buffer the running patch came from, following it through saves,
 * renames and closes. `followSourceId` hears when the running buffer's
 * stable id changes, so what shows its patch can follow.
 */
export function useRunningBuffer(
    buffers: EditorBuffer[],
    mixer: MixerController,
    followSourceId: (prevSourceId: string, nextSourceId: string) => void,
) {
    const [running, setRunning] = useState(NOT_RUNNING);
    const runningRef = useRef(running);
    useEffect(() => {
        const prev = runningRef.current;
        if (
            prev.sourceId !== null &&
            prev.sourceId === running.sourceId &&
            prev.bufferId !== null &&
            running.bufferId !== null &&
            prev.bufferId !== running.bufferId
        ) {
            renameSlotRunBuffer(prev.bufferId, running.bufferId);
        }
        runningRef.current = running;
        if (running.bufferId !== null) {
            mixer.edits.setBufferPath(running.bufferId);
        }
    }, [mixer, running]);

    // Saving an untitled buffer or renaming a file changes the running
    // buffer's path identity, which follows it here. An untitled buffer's
    // path identity is its id, which a new untitled buffer reuses, so once
    // the running one closes no buffer holds the running patch; a closed
    // file keeps its path, and reconciles to its buffer id once opened.
    if (running.sourceId !== null) {
        const buffer = buffers.find((b) => b.id === running.sourceId);
        if (buffer && getBufferId(buffer) !== running.bufferId) {
            setRunning({ ...running, bufferId: getBufferId(buffer) });
        } else if (!buffer && UNTITLED_SOURCE_ID_RE.test(running.sourceId)) {
            setRunning(NOT_RUNNING);
        } else if (!buffer && running.bufferId !== null) {
            const opened = buffers.find(
                (b) => getBufferId(b) === running.bufferId,
            );
            if (opened && opened.id !== running.sourceId) {
                setRunning({ bufferId: running.bufferId, sourceId: opened.id });
                followSourceId(running.sourceId, opened.id);
            }
        }
    }

    /** Follow a playing untitled buffer when it promotes over an existing open file. */
    const renameRunningBuffer = (oldBufferId: string, newBufferId: string) => {
        if (oldBufferId === newBufferId) {
            return;
        }
        renameSlotRunBuffer(oldBufferId, newBufferId);
        const cur = runningRef.current;
        if (cur.bufferId === oldBufferId || cur.sourceId === oldBufferId) {
            const target = buffers.find((b) => getBufferId(b) === newBufferId);
            const nextSourceId = target?.id ?? newBufferId;
            setRunning({ bufferId: newBufferId, sourceId: nextSourceId });
            if (cur.sourceId !== null && cur.sourceId !== nextSourceId) {
                followSourceId(cur.sourceId, nextSourceId);
            }
        }
    };

    return { renameRunningBuffer, running, setRunning };
}
