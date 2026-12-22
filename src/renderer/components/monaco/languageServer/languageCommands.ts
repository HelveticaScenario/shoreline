import type { IDisposable, IPosition, editor } from 'monaco-editor';
import {
    OPEN_DOCS_COMMAND,
    PLACE_CURSOR_COMMAND,
    RENAME_AT_POSITION_COMMAND,
} from '../../../../shared/languageTooling';
import { parseDocsPageUri } from '../../../../shared/dsl/docsIndex';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { executeCommand } from '../../../keybindings/commands';
import { releasePeer } from '../../../session/peerFollow';
import { SHOW_DOCS_COMMAND, toDocsTarget } from '../../docsCommand';
import { toMonacoPosition } from '../positions';

/** The editor showing the document `uri`. */
export function editorForUri(
    monaco: Monaco,
    uri: string,
): editor.ICodeEditor | undefined {
    return monaco.editor
        .getEditors()
        .find((e) => e.getModel()?.uri.toString() === uri);
}

/** The editor contribution that shows a short message at a position. */
interface MessageController extends editor.IEditorContribution {
    showMessage(message: string, position: IPosition): void;
}

/** Shows `message` at `position`, or at the cursor, of the editor of `uri`. */
export function showEditorMessage(
    monaco: Monaco,
    uri: string,
    message: string,
    position?: IPosition,
): void {
    const ed = editorForUri(monaco, uri);
    const at = position ?? ed?.getPosition();
    if (at) {
        ed?.getContribution<MessageController>(
            'editor.contrib.messageController',
        )?.showMessage(message, at);
    }
}

/** Moves the cursor of the editor of `uri` to a 0-based position. */
function placeCursor(
    monaco: Monaco,
    uri: string,
    line: number,
    character: number,
): editor.ICodeEditor | undefined {
    const ed = editorForUri(monaco, uri);
    releasePeer();
    ed?.setPosition(toMonacoPosition({ character, line }));
    ed?.focus();
    return ed;
}

/** The commands the server's answers run, and the opener of docs pages. */
export function registerLanguageCommands(monaco: Monaco): IDisposable[] {
    return [
        monaco.editor.registerCommand(
            OPEN_DOCS_COMMAND,
            (_accessor, arg: unknown) => {
                const target = toDocsTarget(arg);
                if (target) {
                    executeCommand(SHOW_DOCS_COMMAND, target);
                }
            },
        ),
        monaco.editor.registerCommand(
            RENAME_AT_POSITION_COMMAND,
            (_accessor, uri: string, line: number, character: number) => {
                placeCursor(monaco, uri, line, character)?.trigger(
                    'shoreline-lsp',
                    'editor.action.rename',
                    {},
                );
            },
        ),
        monaco.editor.registerCommand(
            PLACE_CURSOR_COMMAND,
            (_accessor, uri: string, line: number, character: number) => {
                placeCursor(monaco, uri, line, character);
            },
        ),
        monaco.editor.registerEditorOpener({
            openCodeEditor(_source, resource) {
                const target = parseDocsPageUri(resource.toString());
                if (!target) {
                    return false;
                }
                executeCommand(SHOW_DOCS_COMMAND, target);
                return true;
            },
        }),
    ];
}
