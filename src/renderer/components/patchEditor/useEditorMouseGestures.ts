import { useEffect, useEffectEvent } from 'react';
import type { editor } from 'monaco-editor';
import type { CodeStyle } from '@shoreline/lang';
import { DOCS_PAGE_SCHEME } from '../../../shared/dsl/docsIndex';
import electronAPI from '../../electronAPI';
import {
    buildEditorMenuItems,
    placeContextMenuCaret,
} from '../../keybindings/editorMenuItems';
import { dispatchCommand } from '../../keybindings/dispatch';
import { installWorkspacePathDrop } from '../monaco/workspacePathDrop';
import { definitionAtViaLsp } from '../monaco/languageServer/languageClient';

/** How long a go-to may take to land before the peek opens anyway. */
const GO_TO_LANDING_MS = 1000;

/**
 * Resolves once the caret of `editor` sits in [start, end] of its model, or
 * after {@link GO_TO_LANDING_MS} if it never does.
 */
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

/** Monaco's Cmd/Ctrl + hover link: its preview of the definition's source. */
interface DefinitionLink extends editor.IEditorContribution {
    getPreviewValue(model: editor.ITextModel, ...rest: unknown[]): unknown;
}

const DEFINITION_LINK = 'editor.contrib.gotodefinitionatposition';

interface EditorMouseGesturesParams {
    editor: editor.IStandaloneCodeEditor | null;
    /** Whether the module schemas have loaded; peeking a symbol waits for them. */
    dslReady: boolean;
    codeStyle: CodeStyle;
}

/**
 * The mouse gestures the editor adds to Monaco's own: a right-click opens
 * the native context menu, Cmd/Ctrl + click opens a name's docs or peeks its
 * definition, and a file dragged from the explorer drops in as its path.
 */
export function useEditorMouseGestures({
    editor,
    dslReady,
    codeStyle,
}: EditorMouseGesturesParams) {
    const currentStyle = useEffectEvent(() => codeStyle);

    // A native Electron menu, built from the command registry, whose chosen
    // item goes through the shared command path. Monaco's built-in menu is
    // disabled in the editor options.
    useEffect(() => {
        if (!editor) {
            return;
        }
        const contextSub = editor.onContextMenu((e) => {
            // Focus on every right-click (editor convention) so the native
            // clipboard roles act on this editor.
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
            // Registry commands run via the registry; editor actions and core
            // editor commands are triggered on this editor. Clipboard roles
            // never round-trip: they are handled natively in the main process.
            // Refocus first: the native menu took focus, and editor commands
            // (Go to Definition, etc.) need the editor focused to act.
            editor.focus();
            dispatchCommand(action.commandId);
        });
        return () => {
            contextSub.dispose();
            disposeCommandSub();
        };
    }, [editor]);

    // Cmd/Ctrl + hover previews no docs page: the hover beside it shows the
    // same docs in full.
    useEffect(() => {
        const link = editor?.getContribution<DefinitionLink>(DEFINITION_LINK);
        if (!link) {
            return;
        }
        const preview = link.getPreviewValue.bind(link);
        link.getPreviewValue = (model, ...rest) =>
            model.uri.scheme === DOCS_PAGE_SCHEME
                ? undefined
                : preview(model, ...rest);
        return () => {
            Reflect.deleteProperty(link, 'getPreviewValue');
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
            // Monaco's own Cmd/Ctrl + click goes to the definition, which
            // opens the docs of a name they cover; anything else peeks, at
            // the clicked name. A go-to within this buffer moves the caret,
            // which would close the peek, so the peek waits for it to land.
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
            () => currentStyle().quote,
        );
        return () => drop.dispose();
    }, [editor]);
}
