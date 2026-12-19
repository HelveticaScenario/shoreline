import type { editor } from 'monaco-editor';
import { pullEdit, type PullRefusal } from '../../shared/slotSplice';
import { applyAsOneUndoStep } from './applyAsOneUndoStep';

/**
 * Makes slot `slotId` of the live buffer `model` hold its text in `nodeText`
 * (see `pullEdit`), as one undo step through the buffer's shared document, so
 * in a session it is the puller's edit. Returns the refusal, if any.
 */
export function pullSlot(
    model: editor.ITextModel,
    nodeText: string,
    slotId: string,
): PullRefusal | null {
    const edit = pullEdit(model.getValue(), nodeText, slotId);
    if (edit === null || 'refused' in edit) {
        return edit;
    }
    const start = model.getPositionAt(edit.start);
    const end = model.getPositionAt(edit.end);
    applyAsOneUndoStep(model, [
        {
            range: {
                endColumn: end.column,
                endLineNumber: end.lineNumber,
                startColumn: start.column,
                startLineNumber: start.lineNumber,
            },
            text: edit.text,
        },
    ]);
    return null;
}
