import * as vscode from 'vscode';
import type { Middleware } from 'vscode-languageclient';
import { OPEN_DOCS_COMMAND } from '../../../../shared/languageTooling';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { msSinceLiteralWrite } from '../../../session/literalRooms';
import { toMonacoPosition } from '../positions';
import { guardCodeActions } from './codeActionGuard';
import { completionsWhileTyping } from './completionsWhileTyping';
import { docsDocumentsMiddleware } from './docsDocuments';
import { showEditorMessage } from './languageCommands';

/** How long after the last change the editor asks for diagnostics. */
const DIAGNOSTICS_DELAY_MS = 120;

/**
 * The editor asks for hints again once an edit is 800 ms old. Until then it
 * cuts short the hints before the cursor on its line, to keep the cursor
 * still while the user types. A request this long after a control's write
 * is taken for that one.
 */
const HINTS_RESTED_MS = 750;

/**
 * When an earlier request goes ahead after all. The one at 800 ms cancels it
 * first, except in an editor that began to show the code after the write. The
 * editor waits longer after each edit the longer its answers take, so no
 * request may be answered late as a matter of course.
 */
const HINTS_HELD_MS = 2000;

const TRUSTED_DOCS_LINKS = { enabledCommands: [OPEN_DOCS_COMMAND] };

function trustMarkdown(value: unknown): void {
    if (value instanceof vscode.MarkdownString) {
        value.isTrusted = TRUSTED_DOCS_LINKS;
    }
}

/** Waits `ms`, or throws as soon as `token` is cancelled. */
function delay(ms: number, token: vscode.CancellationToken): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            subscription.dispose();
            resolve();
        }, ms);
        const subscription = token.onCancellationRequested(() => {
            clearTimeout(timer);
            subscription.dispose();
            reject(new vscode.CancellationError());
        });
    });
}

/** Throws once `token` is cancelled. */
function cancelled(token: vscode.CancellationToken): Promise<never> {
    return new Promise((_, reject) => {
        const cancel = () => reject(new vscode.CancellationError());
        if (token.isCancellationRequested) {
            cancel();
        } else {
            token.onCancellationRequested(cancel);
        }
    });
}

/**
 * What the editor adds to the client's own requests. Edits carry no version
 * through the extension API, so a rename or code action answered for text the
 * editor has moved past is dropped here. One per connection.
 */
export function createMiddleware(monaco: Monaco): Middleware {
    const modelOf = (uri: vscode.Uri) =>
        monaco.editor.getModel(monaco.Uri.parse(uri.toString()));
    const movedPast = (uri: vscode.Uri, version: number): boolean =>
        modelOf(uri)?.getVersionId() !== version;

    /** Shows why a rename was refused: the editor shows nothing for an edit
     *  refused once the new name is typed. */
    const refuseRename = (
        document: vscode.TextDocument,
        position: vscode.Position,
        reason: string,
    ): vscode.WorkspaceEdit => {
        showEditorMessage(
            monaco,
            document.uri.toString(),
            reason,
            toMonacoPosition(position),
        );
        return new vscode.WorkspaceEdit();
    };

    return {
        ...docsDocumentsMiddleware(),
        async provideDiagnostics(document, previousResultId, token, next) {
            await delay(DIAGNOSTICS_DELAY_MS, token);
            return next(document, previousResultId, token);
        },
        async provideCodeActions(document, range, context, token, next) {
            const { version } = document;
            const actions = await next(document, range, context, token);
            if (!actions || movedPast(document.uri, version)) {
                return [];
            }
            return guardCodeActions(actions, document, version);
        },
        /**
         * Hints the editor shows move with the text, and any answer replaces
         * them, an empty one too. So an answer the text has moved past is
         * never given: the edit has the editor ask again, which cancels this
         * request. A control writing a literal changes no hint, so its drag
         * keeps those shown.
         */
        async provideInlayHints(document, range, token, next) {
            const model = modelOf(document.uri);
            const sinceWrite = model && msSinceLiteralWrite(model);
            if (sinceWrite !== null && sinceWrite < HINTS_RESTED_MS) {
                await delay(HINTS_HELD_MS - sinceWrite, token);
            }
            const { version } = document;
            const hints = await next(document, range, token);
            if (movedPast(document.uri, version)) {
                await cancelled(token);
            }
            return hints;
        },
        async provideRenameEdits(document, position, newName, token, next) {
            const { version } = document;
            let edit: vscode.WorkspaceEdit | null | undefined;
            try {
                edit = await next(document, position, newName, token);
            } catch (error) {
                if (
                    token.isCancellationRequested ||
                    !(error instanceof Error)
                ) {
                    throw error;
                }
                return refuseRename(document, position, error.message);
            }
            if (token.isCancellationRequested) {
                return null;
            }
            if (movedPast(document.uri, version)) {
                return refuseRename(
                    document,
                    position,
                    'The code changed, so nothing was renamed. Rename again.',
                );
            }
            return (
                edit ?? refuseRename(document, position, 'Nothing was renamed')
            );
        },
        async provideCompletionItem(document, position, context, token, next) {
            const result = await completionsWhileTyping(
                document,
                position,
                context,
                token,
                next,
            );
            const items = Array.isArray(result) ? result : result?.items;
            for (const item of items ?? []) {
                trustMarkdown(item.documentation);
            }
            return result;
        },
        async resolveCompletionItem(item, token, next) {
            const resolved = await next(item, token);
            trustMarkdown(resolved?.documentation);
            return resolved;
        },
        async provideHover(document, position, token, next) {
            const hover = await next(document, position, token);
            hover?.contents.forEach(trustMarkdown);
            return hover;
        },
        async provideSignatureHelp(document, position, context, token, next) {
            const help = await next(document, position, context, token);
            for (const signature of help?.signatures ?? []) {
                trustMarkdown(signature.documentation);
                for (const param of signature.parameters) {
                    trustMarkdown(param.documentation);
                }
            }
            return help;
        },
    };
}
