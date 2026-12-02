import { useEffect, useEffectEvent } from 'react';
import type { editor } from 'monaco-editor';
import electronAPI from '../../electronAPI';
import {
    buildEditorMenuItems,
    placeContextMenuCaret,
} from '../../keybindings/editorMenuItems';
import { dispatchCommand } from '../../keybindings/dispatch';
import { installWorkspacePathDrop } from '../monaco/workspacePathDrop';
import { definitionAtViaLsp } from '../monaco/languageServer/languageClient';
import type { EditorCodeFormat } from './codeFormat';

/** How long a go-to may take to land before the peek opens anyway. */
const GO_TO_LANDING_MS = 1000;

function caretWithin(
    editor: editor.IStandaloneCodeEditor,
    start: number,
    end: number,
): Promise<void> {
    const landed = () => {
        const model = editor.getModel();
        const caret = editor.getPosition();
        if (!model || !caret) {
            return true;
        }
        const offset = model.getOffsetAt(caret);
        return offset >= start && offset <= end;
    };
    if (landed()) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            listener.dispose();
            resolve();
        };
        const timer = setTimeout(done, GO_TO_LANDING_MS);
        const listener = editor.onDidChangeCursorPosition(() => {
            if (landed()) {
                done();
            }
        });
    });
}

interface EditorMouseGesturesParams {
    editor: editor.IStandaloneCodeEditor | null;
    /** Whether the module schemas have loaded; peeking a symbol waits for them. */
    dslReady: boolean;
    codeFormat: EditorCodeFormat;
}

/**
 * The mouse gestures the editor adds to Monaco's own: a right-click opens
 * the native context menu, Cmd/Ctrl + click opens a name's docs or peeks its
 * definition, and a file dragged from the explorer drops in as its path.
 */
export function useEditorMouseGestures({
    editor,
    dslReady,
    codeFormat,
}: EditorMouseGesturesParams) {
    const currentFormat = useEffectEvent(() => codeFormat);

    useEffect(() => {
        if (!editor) {
            return;
        }
        const contextSub = editor.onContextMenu((e) => {
            editor.focus();
            placeContextMenuCaret(editor, e.target.position);
            void electronAPI.showContextMenu({
                items: buildEditorMenuItems(editor),
                target: 'editor',
                type: 'editor',
            });
        });
        const disposeCommandSub = electronAPI.onContextMenuCommand((action) => {
            if (action.command !== 'editor' || !action.commandId) {
                return;
            }
            editor.focus();
            dispatchCommand(action.commandId);
        });
        return () => {
            contextSub.dispose();
            disposeCommandSub();
        };
    }, [editor]);

    // Cmd (Mac) / Ctrl (Win/Linux) + click peeks a definition no docs cover.
    useEffect(() => {
        if (!editor || !dslReady) {
            return;
        }
        const disposable = editor.onMouseDown((e) => {
            if (!e.event.metaKey && !e.event.ctrlKey) {
                return;
            }
            const position = e.target.position;
            const model = editor.getModel();
            if (position == null || !model) {
                return;
            }
            editor.focus();
            void definitionAtViaLsp(model, position)
                .catch(() => null)
                .then(async (found) => {
                    if (!found || found.docs || editor.getModel() !== model) {
                        return;
                    }
                    if (found.definition?.model === model) {
                        await caretWithin(
                            editor,
                            found.definition.start,
                            found.definition.end,
                        );
                    }
                    if (editor.getModel() !== model) {
                        return;
                    }
                    editor.setPosition(position);
                    editor.trigger('api', 'editor.action.peekDefinition', {});
                });
        });
        return () => disposable.dispose();
    }, [editor, dslReady]);

    useEffect(() => {
        if (!editor) {
            return;
        }
        const drop = installWorkspacePathDrop(
            editor,
            () => currentFormat().quote,
        );
        return () => drop.dispose();
    }, [editor]);
}
