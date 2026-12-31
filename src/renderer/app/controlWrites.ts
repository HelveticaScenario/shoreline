/**
 * How long a control holds still before its move counts as settled. What takes
 * reading a whole patch waits for that, as it takes longer than a frame.
 */
export const CONTROL_SETTLE_MS = 120;

let isWriting = false;

/** Runs `write`, which puts a control's value in a model. */
export function writeFromControl<T>(write: () => T): T {
    const wasWriting = isWriting;
    isWriting = true;
    try {
        return write();
    } finally {
        isWriting = wasWriting;
    }
}

/** Whether the model change being told of is a control's, not the user's typing. */
export const isControlWriting = (): boolean => isWriting;
