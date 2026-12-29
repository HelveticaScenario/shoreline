import type { editor, IDisposable } from 'monaco-editor';
import { diffEdits } from '@shoreline/lang';
import type { InvokeAPI } from '../../preload/invokeApi';
import { rangeOfSpan } from '../components/monaco/positions';
import { stopBufferUndoCapturing } from '../session/sessionBufferHooks';

type RestoreApi = Pick<InvokeAPI['history'], 'restore' | 'undoRestore'>;

/** The restores that edited the buffer of `filePath`, oldest first, of which the first `standing` are not undone. */
interface Restores {
    api: RestoreApi;
    filePath: string;
    made: { id: string; replaced: string; text: string }[];
    standing: number;
    /** Follows the text of the buffer's model. */
    listener: IDisposable;
}

const restoresOf = new WeakMap<editor.ITextModel, Restores>();

/** Takes restores back and makes them again as `model`'s text goes back and forth over them. */
function follow(
    model: editor.ITextModel,
    { api, filePath, made, standing }: Omit<Restores, 'listener'>,
): Restores {
    const listener = model.onDidChangeContent(() => {
        const text = model.getValue();
        const last = restores.made[restores.standing - 1];
        const next = restores.made[restores.standing];
        let followed: Promise<unknown>;
        if (text === last?.replaced) {
            restores.standing -= 1;
            followed = api.undoRestore(filePath, last.id);
        } else if (text === next?.text) {
            restores.standing += 1;
            followed = api.restore(filePath, next.id);
        } else {
            return;
        }
        followed.catch((error: unknown) => {
            console.error('Failed to follow the restore:', error);
        });
    });
    const restores: Restores = { api, filePath, listener, made, standing };
    restoresOf.set(model, restores);
    return restores;
}

/**
 * Follows the restores of `from` in `to`, the model their buffer has once its
 * path is `filePath`, in place of any followed there.
 */
export function carryRestores(
    from: editor.ITextModel,
    to: editor.ITextModel,
    filePath: string,
): void {
    restoresOf.get(to)?.listener.dispose();
    restoresOf.delete(to);
    const restores = restoresOf.get(from);
    if (restores) {
        restores.listener.dispose();
        restoresOf.delete(from);
        follow(to, { ...restores, filePath });
    }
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
    api: RestoreApi;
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
        const restores =
            restoresOf.get(model) ??
            follow(model, { api, filePath, made: [], standing: 0 });
        restores.made.splice(restores.standing);
        restores.made.push({ id, replaced, text });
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
