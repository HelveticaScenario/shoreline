import type { IDisposable, IRange } from 'monaco-editor';
import * as vscode from 'vscode';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { toMonacoRange } from '../positions';
import { showEditorMessage } from './languageCommands';

/** Editor command: applies a {@link GuardedEdit}. */
const APPLY_CODE_ACTION_COMMAND = 'shoreline.applyCodeAction';

/** A code action's edit and the only text it may change. Plain data: command
 *  arguments cross to the editor as JSON. */
interface GuardedEdit {
    uri: string;
    version: number;
    edits: { range: IRange; text: string }[];
    /** Runs once the edit is in. */
    command?: { id: string; arguments: unknown[] };
}

/**
 * `actions` with each edit moved into a command that applies it only to
 * `version` of `document`. The editor keeps an open action menu while the text
 * changes under it, and the extension API carries no version with an edit. An
 * edit to any other document has no version to hold it to, so its action goes.
 */
export function guardCodeActions(
    actions: readonly (vscode.Command | vscode.CodeAction)[],
    document: { uri: vscode.Uri },
    version: number,
): (vscode.Command | vscode.CodeAction)[] {
    const uri = document.uri.toString();
    return actions.filter((action) => {
        if (!('edit' in action) || !action.edit) {
            return true;
        }
        const entries = action.edit.entries();
        if (entries.some(([target]) => target.toString() !== uri)) {
            return false;
        }
        const guarded: GuardedEdit = {
            edits: entries.flatMap(([, edits]) =>
                edits.map(({ newText, range }) => ({
                    range: toMonacoRange(range),
                    text: newText,
                })),
            ),
            uri,
            version,
        };
        if (action.command) {
            guarded.command = {
                arguments: action.command.arguments ?? [],
                id: action.command.command,
            };
        }
        action.edit = undefined;
        action.command = {
            arguments: [guarded],
            command: APPLY_CODE_ACTION_COMMAND,
            title: action.title,
        };
        return true;
    });
}

export function registerCodeActionCommand(monaco: Monaco): IDisposable {
    return monaco.editor.registerCommand(
        APPLY_CODE_ACTION_COMMAND,
        (_accessor, { command, edits, uri, version }: GuardedEdit) => {
            const model = monaco.editor.getModel(monaco.Uri.parse(uri));
            if (model?.getVersionId() !== version) {
                showEditorMessage(
                    monaco,
                    uri,
                    'The code changed, so this action no longer fits. Open the menu again.',
                );
                return;
            }
            model.pushStackElement();
            model.pushEditOperations([], edits, () => null);
            model.pushStackElement();
            if (command) {
                void vscode.commands.executeCommand(
                    command.id,
                    ...command.arguments,
                );
            }
        },
    );
}
