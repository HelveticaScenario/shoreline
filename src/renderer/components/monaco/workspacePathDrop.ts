/**
 * Inserts workspace asset paths dragged from the file explorer into the editor,
 * replacing an existing string literal at the drop point or inserting a new one.
 */
import type { editor } from 'monaco-editor';
import {
    dialectForPath,
    parseShoreline,
    quoteFreely,
    stringAt,
} from '@shoreline/lang';
import { rangeOfSpan } from './positions';

/** Drag data type the file explorer sets to a file's `/`-rooted path. */
export const WORKSPACE_PATH_MIME = 'application/x-shoreline-workspace-path';

/**
 * Lets a file dragged from the explorer drop into the editor: onto a string
 * literal it replaces the literal with the path, elsewhere it inserts the path
 * as a new literal. Either way `quoteFreely` quotes it, preferring `quote()`.
 */
export function installWorkspacePathDrop(
    editorInstance: editor.IStandaloneCodeEditor,
    quote: () => string,
): { dispose: () => void } {
    const node = editorInstance.getContainerDomNode();
    const carriesPath = (e: DragEvent) =>
        e.dataTransfer?.types.includes(WORKSPACE_PATH_MIME) ?? false;

    const onDragOver = (e: DragEvent) => {
        if (!carriesPath(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer!.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
        if (!carriesPath(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const path = e.dataTransfer!.getData(WORKSPACE_PATH_MIME);
        const model = editorInstance.getModel();
        const position = editorInstance.getTargetAtClientPoint(
            e.clientX,
            e.clientY,
        )?.position;
        if (!path || !model || !position) return;

        const offset = model.getOffsetAt(position);
        const span = stringAt(
            parseShoreline(model.getValue(), {
                dialect: dialectForPath(model.uri.toString()),
            }),
            offset,
        )?.span;
        const isClosed = span !== undefined && offset < span.end;
        const range = rangeOfSpan(
            model,
            isClosed ? span : { end: offset, start: offset },
        );
        const text = quoteFreely(path, quote());
        editorInstance.focus();
        editorInstance.executeEdits('workspace-path-drop', [
            {
                forceMoveMarkers: true,
                range,
                text,
            },
        ]);
        editorInstance.setPosition({
            column: range.startColumn + text.length,
            lineNumber: range.startLineNumber,
        });
    };
    node.addEventListener('dragover', onDragOver, true);
    node.addEventListener('drop', onDrop, true);
    return {
        dispose: () => {
            node.removeEventListener('dragover', onDragOver, true);
            node.removeEventListener('drop', onDrop, true);
        },
    };
}
