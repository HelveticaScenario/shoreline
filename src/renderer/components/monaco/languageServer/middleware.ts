import type { editor } from 'monaco-editor';
import * as vscode from 'vscode';
import type { Middleware } from 'vscode-languageclient';
import { OPEN_DOCS_COMMAND } from '../../../../shared/languageTooling';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { msSinceLiteralWrite } from '../../../session/literalWidths';
import { toMonacoPosition } from '../positions';
import { guardCodeActions } from './codeActionGuard';
import { completionsWhileTyping } from './completionsWhileTyping';
import { docsDocumentsMiddleware } from './docsDocuments';
import { showEditorMessage } from './languageCommands';

/** How long after the last change the editor asks for diagnostics. */
const DIAGNOSTICS_DELAY_MS = 120;

/** How long after a control's write hints are asked for. Until then the editor
 *  cuts short those before the cursor on its line. */
const HINTS_REST_MS = 800;

/** A model with an event its typings leave out: it fires when a first editor
 *  shows the model, and when the last one stops. */
type ShownModel = editor.ITextModel & {
    onDidChangeAttached: vscode.Event<void>;
};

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
        token.onCancellationRequested(() =>
            reject(new vscode.CancellationError()),
        );
    });
}

/**
 * What the editor adds to the client's own requests. Edits carry no version
 * through the extension API, so a rename or code action answered for text the
 * editor has moved past is dropped here. One per connection.
 */
export function createMiddleware(monaco: Monaco): Middleware {
    const modelOf = (uri: vscode.Uri) =>
        monaco.editor.getModel(
            monaco.Uri.parse(uri.toString()),
        ) as ShownModel | null;
    const movedPast = (uri: vscode.Uri, version: number): boolean =>
        modelOf(uri)?.getVersionId() !== version;
    /** The version of the text each model's hints were last given for. An
     *  editor that stops showing a model drops its hints. */
    const hinted = new WeakMap<ShownModel, number>();
    const noteHinted = (model: ShownModel, version: number) => {
        if (!hinted.has(model)) {
            const attached = model.onDidChangeAttached(() => {
                hinted.delete(model);
                attached.dispose();
            });
        }
        hinted.set(model, version);
    };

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
         * keeps those shown if they are for the text it began with.
         */
        async provideInlayHints(document, range, token, next) {
            const model = modelOf(document.uri);
            const restLeft = () =>
                model
                    ? HINTS_REST_MS -
                      msSinceLiteralWrite(model, hinted.get(model) ?? 0)
                    : 0;
            while (restLeft() > 0) {
                await delay(restLeft(), token);
            }
            const { version } = document;
            const hints = await next(document, range, token);
            if (movedPast(document.uri, version)) {
                await cancelled(token);
            }
            if (model && hints && !token.isCancellationRequested) {
                noteHinted(model, version);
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
