import { useLayoutEffect, useRef } from 'react';
import type { editor } from 'monaco-editor';
import { carryModelRanges } from '../../app/modelAnchors';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { carryRestores } from '../../history/restoreNode';
import { setSessionApplyingRemote } from '../../session/sessionBridge';
import { renameSessionDoc } from '../../session/sessionEditorBinding';
import { formatPath } from '../monaco/monacoHelpers';
import { carryStepAnchors } from '../monaco/moduleStateTracking';
import { bufferLanguage } from '../monaco/patchLanguage';

interface MovedBuffer {
    from: string;
    to: string;
}

/** `moves` ordered so that a buffer leaves a path before another takes it. */
function inMoveOrder(moves: readonly MovedBuffer[]): MovedBuffer[] {
    const waiting = [...moves];
    const ordered: MovedBuffer[] = [];
    while (waiting.length > 0) {
        const free = waiting.findIndex(
            ({ to }) => !waiting.some((other) => other.from === to),
        );
        ordered.push(...waiting.splice(Math.max(free, 0), 1));
    }
    return ordered;
}

/** Gives the buffer at `to` a model with the text, tracked ranges and
 *  history restores of the one at `from`. */
function carryModel(monaco: Monaco, { from, to }: MovedBuffer): void {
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
    openSourceIds,
}: {
    monaco: Monaco | null;
    openFiles: readonly string[];
    /** The stable id of each buffer of `openFiles`. */
    openSourceIds: readonly string[];
}): void {
    const pathsRef = useRef<ReadonlyMap<string, string>>(new Map());
    useLayoutEffect(() => {
        const previous = pathsRef.current;
        pathsRef.current = new Map(
            openSourceIds.map((id, i) => [id, openFiles[i]]),
        );
        if (!monaco) {
            return;
        }
        const moves = [...pathsRef.current].flatMap(([id, to]) => {
            const from = previous.get(id);
            return from === undefined || from === to ? [] : [{ from, to }];
        });
        for (const move of inMoveOrder(moves)) {
            renameSessionDoc(move.from, move.to);
            carryModel(monaco, move);
        }
    }, [monaco, openFiles, openSourceIds]);
}
