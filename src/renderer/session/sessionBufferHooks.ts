/** Always-on buffer CRDT hooks: state export for Host seeding, `EditGesture` previews and undo grouping, and undo in a buffer the editor does not show. */

import type { SourceEdit } from '@shoreline/lang';

type BufferStateEncoder = (
    bufferId: string,
    expectedContent?: string,
) => Uint8Array | null;
let bufferStateEncoder: BufferStateEncoder | null = null;

export function setBufferStateEncoder(
    encoder: BufferStateEncoder | null,
): void {
    bufferStateEncoder = encoder;
}

export function encodeBufferYjsState(
    bufferId: string,
    expectedContent?: string,
): Uint8Array | undefined {
    return bufferStateEncoder?.(bufferId, expectedContent) ?? undefined;
}

type BufferUri = {
    fsPath?: string;
    path?: string;
    toString?: () => string;
} | null;

interface BufferGestureHook {
    preview(
        uri: BufferUri,
        isContinuation: boolean,
        edits: readonly SourceEdit[],
        write: () => void,
    ): void;
    land(uri: BufferUri, joinsLast: boolean): void;
    formatInGesture(uri: BufferUri, fn: () => void): void;
    runHistory(bufferId: string, command: 'undo' | 'redo'): void;
    stopUndoCapturing(uri: BufferUri): void;
}

let bufferGestureHook: BufferGestureHook | null = null;

export function setBufferGestureHook(hook: BufferGestureHook | null): void {
    bufferGestureHook = hook;
}

/**
 * Run `write`, which makes sequential `edits` to the buffer's model, as a step
 * of a gesture. The buffer's doc takes them when the gesture lands.
 */
export function previewBufferGesture(
    uri: BufferUri,
    isContinuation: boolean,
    edits: readonly SourceEdit[],
    write: () => void,
): void {
    if (bufferGestureHook) {
        bufferGestureHook.preview(uri, isContinuation, edits, write);
    } else {
        write();
    }
}

/** Put the buffer's gesture previews in its doc, as one undo step, or if it
 *  `joinsLast`, in the step of the gesture that landed last. */
export function landBufferGesture(uri: BufferUri, joinsLast = false): void {
    bufferGestureHook?.land(uri, joinsLast);
}

/** Run `fn`, which formats what the last gesture wrote, in its undo step. */
export function formatInBufferGesture(uri: BufferUri, fn: () => void): void {
    if (bufferGestureHook) {
        bufferGestureHook.formatInGesture(uri, fn);
    } else {
        fn();
    }
}

/**
 * Undo or redo the local user's last edit in the buffer, shown or not. Does
 * nothing for a closed buffer.
 */
export function runBufferHistory(
    bufferId: string,
    command: 'undo' | 'redo',
): void {
    bufferGestureHook?.runHistory(bufferId, command);
}

export function stopBufferUndoCapturing(uri: BufferUri): void {
    bufferGestureHook?.stopUndoCapturing(uri);
}
