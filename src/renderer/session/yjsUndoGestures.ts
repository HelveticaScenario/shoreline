import {
    CONTROL_ORIGIN,
    FORMAT_ORIGIN,
    LOCAL_ORIGIN,
    type RendererDocEntry,
} from './yjsDocEntry';

/** Runs `fn`, whose edits join the undo step of the gesture they continue, or start one. */
export function runInUndoStep(
    { lastEditKind, undoManager }: RendererDocEntry,
    isContinuation: boolean,
    fn: () => void,
): void {
    const { captureTimeout } = undoManager;
    if (isContinuation && lastEditKind === 'gesture') {
        undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    } else {
        undoManager.stopCapturing();
    }
    try {
        fn();
    } finally {
        undoManager.captureTimeout = captureTimeout;
    }
}

/** Groups a doc's undo steps by edit kind: typing, formatting, or a continuous UI gesture. */
export class UndoGestures {
    /** The Yjs origin of each gesture edit being made, innermost last. */
    private readonly origins: string[] = [];

    /** The Yjs origin of a local edit made right now, `isFormat` if formatting made it. */
    originOf(isFormat: boolean): string {
        return this.origins.at(-1) ?? (isFormat ? FORMAT_ORIGIN : LOCAL_ORIGIN);
    }

    /**
     * Execute a synchronous edit belonging to a continuous UI gesture (e.g. slider/EQ drag):
     * - First write (`!isContinuation`) closes any prior undo step.
     * - Continuation writes coalesce into the same `Y.UndoManager` stack item regardless of elapsed time.
     * - Any other edit immediately closes the gesture's undo step via `lastEditKind`.
     *
     * `origin` is the Yjs origin of what `fn` writes.
     */
    run(
        entry: RendererDocEntry | undefined,
        isContinuation: boolean,
        fn: () => void,
        origin: string = CONTROL_ORIGIN,
    ): void {
        this.origins.push(origin);
        try {
            if (entry) {
                runInUndoStep(entry, isContinuation, fn);
            } else {
                fn();
            }
        } finally {
            this.origins.pop();
        }
    }

    /** Record the kind of a local edit from `origin`, closing the undo step when the kind switches. */
    noteLocalEdit(entry: RendererDocEntry, origin: string): void {
        const editKind =
            this.origins.length > 0 || origin === CONTROL_ORIGIN
                ? 'gesture'
                : origin === FORMAT_ORIGIN
                  ? 'format'
                  : 'typing';
        if (entry.lastEditKind !== null && entry.lastEditKind !== editKind) {
            entry.undoManager.stopCapturing();
        }
        entry.lastEditKind = editKind;
    }
}
