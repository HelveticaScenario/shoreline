import {
    CONTROL_ORIGIN,
    LOCAL_ORIGIN,
    type RendererDocEntry,
} from './yjsDocEntry';

/** Runs `fn`, whose edits join the undo step of the gesture they continue, or start one. */
function runInUndoStep(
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

/** Groups a doc's undo steps by edit kind: typing, or a continuous UI gesture. */
export class UndoGestures {
    private depth = 0;

    /** The Yjs origin of a local edit made right now. */
    get origin(): string {
        return this.depth > 0 ? CONTROL_ORIGIN : LOCAL_ORIGIN;
    }

    /**
     * Execute a synchronous edit belonging to a continuous UI gesture (e.g. slider/EQ drag):
     * - First write (`!isContinuation`) closes any prior undo step.
     * - Continuation writes coalesce into the same `Y.UndoManager` stack item regardless of elapsed time.
     * - Any non-gesture typing immediately closes the gesture's undo step via `lastEditKind`.
     */
    run(
        entry: RendererDocEntry | undefined,
        isContinuation: boolean,
        fn: () => void,
    ): void {
        this.depth += 1;
        try {
            if (entry) {
                runInUndoStep(entry, isContinuation, fn);
            } else {
                fn();
            }
        } finally {
            this.depth -= 1;
        }
    }

    /** Record the kind of a local edit from `origin`, closing the undo step when the kind switches. */
    noteLocalEdit(entry: RendererDocEntry, origin: string): void {
        const editKind = origin === CONTROL_ORIGIN ? 'gesture' : 'typing';
        if (entry.lastEditKind !== null && entry.lastEditKind !== editKind) {
            entry.undoManager.stopCapturing();
        }
        entry.lastEditKind = editKind;
    }
}
