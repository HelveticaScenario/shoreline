import { useLayoutEffect, useRef } from 'react';
import type { editor } from 'monaco-editor';
import type { BufferMove } from '../../app/bufferState';
import { carryModelRanges } from '../../app/modelAnchors';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { carryRestores } from '../../history/restoreNode';
import { setSessionApplyingRemote } from '../../session/sessionBridge';
import { renameSessionDoc } from '../../session/sessionEditorBinding';
import { formatPath } from '../monaco/monacoHelpers';
import { carryStepAnchors } from '../monaco/moduleStateTracking';
import { bufferLanguage } from '../monaco/patchLanguage';

/** Gives the buffer at `to` a model with the text, tracked ranges and
 *  history restores of the one at `from`. */
function carryModel(monaco: Monaco, { from, to }: BufferMove): void {
    const modelOf = (path: string): editor.ITextModel | null =>
        monaco.editor.getModel(monaco.Uri.parse(formatPath(path)));
    const old = modelOf(from);
    if (!old || old.isDisposed()) {
        return;
    }
    const text = old.getValue();
    // The buffer's doc already holds the text, so it does not take the write.
    setSessionApplyingRemote(true);
    try {
        const existing = modelOf(to);
        if (existing && existing.getValue() !== text) {
            existing.setValue(text);
        }
        const model =
            existing ??
            monaco.editor.createModel(
                text,
                bufferLanguage(to),
                monaco.Uri.parse(formatPath(to)),
            );
        carryStepAnchors(old, model);
        carryModelRanges(old, model);
        carryRestores(old, model, to);
    } finally {
        setSessionApplyingRemote(false);
    }
}

/**
 * A model's path is fixed, so a buffer that is renamed, moved or saved to a
 * file gets a new one. This carries its undo history and everything anchored
 * in its text there, before the editor switches to it. Call it after
 * `useSessionEditorSync`, which learns the new paths first.
 */
export function useMovedModels({
    monaco,
    openFiles,
    moves,
}: {
    monaco: Monaco | null;
    openFiles: readonly string[];
    /** `BufferState.moves`. */
    moves: readonly BufferMove[];
}): void {
    const lastRef = useRef(moves.at(-1));
    useLayoutEffect(() => {
        const last = lastRef.current;
        lastRef.current = moves.at(-1);
        if (!monaco) {
            return;
        }
        const added = last ? moves.slice(moves.indexOf(last) + 1) : moves;
        for (const move of added) {
            renameSessionDoc(move.from, move.to);
            carryModel(monaco, move);
        }
        // The editor would show a model left at a path over the text of a
        // buffer opened there later.
        for (const { to } of added) {
            if (!openFiles.includes(to)) {
                monaco.editor
                    .getModel(monaco.Uri.parse(formatPath(to)))
                    ?.dispose();
            }
        }
    }, [monaco, openFiles, moves]);
}
