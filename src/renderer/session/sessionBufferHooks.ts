/** Always-on buffer CRDT hooks: state export for Host seeding, and `EditGesture` undo grouping. */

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

interface BufferGestureHook {
    runInGesture(
        uri: { fsPath?: string; path?: string; toString?: () => string } | null,
        isContinuation: boolean,
        fn: () => void,
    ): void;
    stopUndoCapturing(
        uri: { fsPath?: string; path?: string; toString?: () => string } | null,
    ): void;
}

let bufferGestureHook: BufferGestureHook | null = null;

export function setBufferGestureHook(hook: BufferGestureHook | null): void {
    bufferGestureHook = hook;
}

export function runBufferGestureEdit(
    uri: { fsPath?: string; path?: string; toString?: () => string } | null,
    isContinuation: boolean,
    fn: () => void,
): void {
    if (bufferGestureHook) {
        bufferGestureHook.runInGesture(uri, isContinuation, fn);
    } else {
        fn();
    }
}

export function stopBufferUndoCapturing(
    uri: { fsPath?: string; path?: string; toString?: () => string } | null,
): void {
    bufferGestureHook?.stopUndoCapturing(uri);
}
