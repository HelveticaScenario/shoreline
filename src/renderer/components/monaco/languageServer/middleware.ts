import * as vscode from 'vscode';
import type { Middleware } from 'vscode-languageclient';
import { OPEN_DOCS_COMMAND } from '../../../../shared/languageTooling';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { toMonacoPosition } from '../positions';
import { guardCodeActions } from './codeActionGuard';
import { completionsWhileTyping } from './completionsWhileTyping';
import { docsDocumentsMiddleware } from './docsDocuments';
import { noteHoles } from './holeDiagnostics';
import { showEditorMessage } from './languageCommands';

/** How long after the last change the editor asks for diagnostics. */
const DIAGNOSTICS_DELAY_MS = 120;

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

/**
 * What the editor adds to the client's own requests. Edits carry no version
 * through the extension API, so a rename or code action answered for text the
 * editor has moved past is dropped here. One per connection.
 */
export function createMiddleware(monaco: Monaco): Middleware {
    const movedPast = (uri: vscode.Uri, version: number): boolean =>
        monaco.editor
            .getModel(monaco.Uri.parse(uri.toString()))
            ?.getVersionId() !== version;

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
            const report = await next(document, previousResultId, token);
            if (
                report &&
                'items' in report &&
                !(document instanceof vscode.Uri)
            ) {
                report.items = noteHoles(document, report.items);
            }
            return report;
        },
        async provideCodeActions(document, range, context, token, next) {
            const { version } = document;
            const actions = await next(document, range, context, token);
            if (!actions || movedPast(document.uri, version)) {
                return [];
            }
            return guardCodeActions(actions, document, version);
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
