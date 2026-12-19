import type { editor } from 'monaco-editor';
import type { HistoryAPI } from '../../preload/historyApi';
import { stopBufferUndoCapturing } from '../session/sessionBufferHooks';

/**
 * Makes node `id` of `filePath`'s history what the next run and save follow,
 * and replaces `model`'s text with the node's as one undo step. The buffer's
 * text is kept as a save first unless it is what was last saved or what
 * plays, which history already holds; so is text typed while the restore was
 * on its way. False when the history has no such node or the model went away
 * meanwhile.
 */
export async function restoreNode({
    api,
    filePath,
    id,
    model,
    savedText,
}: {
    api: Pick<HistoryAPI, 'restore'>;
    filePath: string;
    id: string;
    /** The live buffer's model. */
    model: editor.ITextModel;
    /** The buffer's text as last saved to disk, when known. */
    savedText: string | null;
}): Promise<boolean> {
    let sent: string;
    let text: string | null;
    do {
        sent = model.getValue();
        text = await api.restore(
            filePath,
            id,
            sent === savedText ? null : sent,
        );
    } while (text !== null && !model.isDisposed() && model.getValue() !== sent);
    if (text === null || model.isDisposed()) {
        return false;
    }
    if (text !== sent) {
        // The buffer's undo runs through its CRDT, which groups edits by
        // time: closing its step on both sides keeps typing just before or
        // after out of the restore's step.
        stopBufferUndoCapturing(model.uri);
        model.pushStackElement();
        model.pushEditOperations(
            null,
            [{ range: model.getFullModelRange(), text }],
            () => null,
        );
        model.pushStackElement();
        stopBufferUndoCapturing(model.uri);
    }
    return true;
}
