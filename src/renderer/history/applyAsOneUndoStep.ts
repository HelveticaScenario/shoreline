import type { editor } from 'monaco-editor';
import { stopBufferUndoCapturing } from '../session/sessionBufferHooks';

/**
 * Applies `edits` to the live buffer `model` as one undo step of their own.
 * The buffer's undo runs through its CRDT, which groups edits by time:
 * closing its step on both sides keeps typing just before or after out of
 * this step.
 */
export function applyAsOneUndoStep(
    model: editor.ITextModel,
    edits: editor.IIdentifiedSingleEditOperation[],
): void {
    stopBufferUndoCapturing(model.uri);
    model.pushStackElement();
    model.pushEditOperations(null, edits, () => null);
    model.pushStackElement();
    stopBufferUndoCapturing(model.uri);
}
