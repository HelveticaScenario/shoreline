import type { RendererDocEntry } from './yjsDocEntry';

/** Groups a doc's undo steps by edit kind: typing, or a continuous UI gesture. */
export class UndoGestures {
    private depth = 0;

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
        if (!entry || entry.disposed || !entry.hydrated) {
            fn();
            return;
        }
        const mergeIntoGesture =
            isContinuation && entry.lastEditKind === 'gesture';
        if (!mergeIntoGesture) {
            entry.undoManager.stopCapturing();
        }
        const prevTimeout = entry.undoManager.captureTimeout;
        if (mergeIntoGesture) {
            entry.undoManager.captureTimeout = Number.POSITIVE_INFINITY;
        }
        this.depth += 1;
        try {
            fn();
        } finally {
            this.depth -= 1;
            entry.undoManager.captureTimeout = prevTimeout;
        }
    }

    /** Record a local edit's kind, closing the undo step when the kind switches. */
    noteLocalEdit(entry: RendererDocEntry): void {
        const editKind = this.depth > 0 ? 'gesture' : 'typing';
        if (entry.lastEditKind !== null && entry.lastEditKind !== editKind) {
            entry.undoManager.stopCapturing();
        }
        entry.lastEditKind = editKind;
    }
}
