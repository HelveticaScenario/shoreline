import type { editor } from 'monaco-editor';
import { diffEdits } from '@shoreline/lang';
import type { InvokeAPI } from '../../preload/invokeApi';
import { rangeOfSpan } from '../components/monaco/positions';
import { stopBufferUndoCapturing } from '../session/sessionBufferHooks';

/** Restores a buffer's edits made, oldest first, of which the first `standing` are not undone. */
interface Restores {
    made: { filePath: string; id: string; replaced: string; text: string }[];
    standing: number;
}

const restoresOf = new WeakMap<editor.ITextModel, Restores>();

/** The restores of `model`, followed as its text goes back and forth over them. */
function followRestores(
    model: editor.ITextModel,
    api: Pick<InvokeAPI['history'], 'restore' | 'undoRestore'>,
): Restores {
    const held = restoresOf.get(model);
    if (held) {
        return held;
    }
    const restores: Restores = { made: [], standing: 0 };
    restoresOf.set(model, restores);
    model.onDidChangeContent(() => {
        const text = model.getValue();
        const last = restores.made[restores.standing - 1];
        const next = restores.made[restores.standing];
        let followed: Promise<unknown>;
        if (text === last?.replaced) {
            restores.standing -= 1;
            followed = api.undoRestore(last.filePath, last.id);
        } else if (text === next?.text) {
            restores.standing += 1;
            followed = api.restore(next.filePath, next.id);
        } else {
            return;
        }
        followed.catch((error: unknown) => {
            console.error('Failed to follow the restore:', error);
        });
    });
    return restores;
}

/**
 * Makes update `id` of `filePath`'s history what the next run follows, and
 * `model`'s text the update's, as one undo step. Only what differs is written,
 * so in a session everyone still holds what the two have in common. Undoing the
 * step takes the restore back, and redoing it restores again. False when the
 * history has no such update, or when `isWanted` no longer holds as it answers:
 * then nothing is restored.
 */
export async function restoreNode({
    api,
    filePath,
    id,
    model,
    isWanted,
}: {
    api: Pick<InvokeAPI['history'], 'restore' | 'undoRestore'>;
    filePath: string;
    id: string;
    /** The live buffer's model. */
    model: editor.ITextModel;
    isWanted: () => boolean;
}): Promise<boolean> {
    const text = await api.restore(filePath, id);
    if (text === null) {
        return false;
    }
    if (!isWanted() || model.isDisposed()) {
        await api.undoRestore(filePath, id);
        return false;
    }
    const replaced = model.getValue();
    if (text !== replaced) {
        const restores = followRestores(model, api);
        restores.made.splice(restores.standing);
        restores.made.push({ filePath, id, replaced, text });
        restores.standing += 1;
        // The buffer's undo runs through its CRDT, which groups edits by
        // time: closing its step on both sides keeps typing just before or
        // after out of the restore's step.
        stopBufferUndoCapturing(model.uri);
        model.pushStackElement();
        model.pushEditOperations(
            null,
            diffEdits(replaced, text).map((edit) => ({
                range: rangeOfSpan(model, edit),
                text: edit.text,
            })),
            () => null,
        );
        model.pushStackElement();
        stopBufferUndoCapturing(model.uri);
    }
    return true;
}
