/**
 * The TypeScript language server's answers on patch models, through
 * vscode-languageclient. Each model is a virtual `.sl` document the server
 * reads through the patch content mapper; the URI converters keep that
 * naming out of the editor. Main answers what the server cannot: the track
 * label checks, from the server's own checker, and the extract and inline
 * refactors.
 */
import type { IDisposable, IPosition, Uri, editor } from 'monaco-editor';
import ts from 'typescript';
import { MonacoLanguageClient } from 'monaco-languageclient';
import * as vscode from 'vscode';
import {
    BrowserMessageReader,
    BrowserMessageWriter,
    CloseAction,
    DefinitionRequest,
    DocumentSymbolRequest,
    ErrorAction,
    type Middleware,
    vsdiag,
} from 'vscode-languageclient/browser';
import {
    LANGUAGE_SERVER_PORT_MESSAGE,
    type LanguageServerInfo,
} from '../../../../shared/ipcTypes';
import { trackNameError } from '../../../../shared/dsl/trackLabels';
import type { ModuleSchema } from '@modular/core';
import type { QuoteStyle } from '../../../../shared/ipcTypes';
import electronAPI from '../../../electronAPI';
import { docsNames, registerDefinitionDocs } from '../definitionDocs';
import { registerOpenLinkCommand } from '../docLinks';
import { definitionTarget } from './definitionTarget';
import { serverDocs } from './serverDocs';
import { ServerDocuments } from './serverDocuments';

import type { Monaco } from '../../../hooks/useCustomMonaco';
import { setDslAnalysis } from '../dslAnalysis';
import { isPatchModel } from '../monacoHelpers';
import { PATCH_LANGUAGE } from '../patchLanguage';
import {
    type TrackKind,
    editorInternalNames,
    groupSuffixAt,
    onLabelOutsideName,
    renamePosition,
    trackLabelChecks,
    trackLabelView,
    TRACK_LABEL_CODE,
} from '../../../../shared/dsl/trackLabelBindings';
import { isDocsExample, isVisibleFrom } from '../docsExampleFiles';
import { isImplicitAnyError } from '../../../../shared/dsl/compilerOptions';

/**
 * Where a rename asked at `position` in `document` renames: a label's
 * mute/solo prefix is its name's. Anywhere else on a label that names no
 * track has nothing to rename, which the error says.
 */
function renameAt(
    document: vscode.TextDocument,
    position: vscode.Position,
): vscode.Position {
    const view = trackLabelView(ts, document.getText());
    const offset = document.offsetAt(position);
    const at = renamePosition(view, offset);
    if (onLabelOutsideName(view, at)) {
        throw new Error(
            groupSuffixAt(view, offset)
                ? 'You cannot rename this element.'
                : "Rename a track from its name, not its label's channel",
        );
    }
    return document.positionAt(at);
}

/** A server of this client's own: every client hears every port's message,
 *  so each takes only the one answering its request. */
function connect(): Promise<{ port: MessagePort; info: LanguageServerInfo }> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
        const onMessage = (event: MessageEvent) => {
            if (
                event.data?.type !== LANGUAGE_SERVER_PORT_MESSAGE ||
                event.data.id !== id
            ) {
                return;
            }
            window.removeEventListener('message', onMessage);
            resolve({ info: event.data.info, port: event.ports[0] });
        };
        window.addEventListener('message', onMessage);
        electronAPI.languageServer.connect(id);
    });
}

/** TypeScript's suggestion in "Cannot find name 'x'. Did you mean 'y'?". */
const SPELLING = /Did you mean '([^']+)'\?/;
const SPELLING_CODES = new Set([2551, 2552]);

/** The track label checks that need the checker, for `document`. */
async function trackDiagnostics(
    document: vscode.TextDocument,
    serverUri: string,
): Promise<vscode.Diagnostic[]> {
    const view = trackLabelView(ts, document.getText());
    if (view.bindings.length === 0) {
        return [];
    }
    const { kinds, taken } = await electronAPI.languageServer.trackKinds(
        serverUri,
        view.analysis.tracks.map(({ track }) => track.name),
    );
    const kindOf = new Map(Object.entries(kinds) as [string, TrackKind][]);
    return trackLabelChecks(ts, view, kindOf, (name) =>
        taken.includes(name),
    ).map((d) => {
        const start = d.start ?? 0;
        const diagnostic = new vscode.Diagnostic(
            new vscode.Range(
                document.positionAt(start),
                document.positionAt(start + (d.length ?? 0)),
            ),
            ts.flattenDiagnosticMessageText(d.messageText, '\n'),
            vscode.DiagnosticSeverity.Error,
        );
        diagnostic.code = TRACK_LABEL_CODE;
        diagnostic.source = 'shoreline';
        return diagnostic;
    });
}

/** The editor contribution that shows a short message at a position. */
interface MessageController extends editor.IEditorContribution {
    showMessage(message: string, position: IPosition): void;
}

/**
 * Shows why a rename was refused at `position` in `document`: the editor
 * shows nothing for an edit refused once the new name is typed.
 */
function refuseRename(
    monaco: Monaco,
    document: vscode.TextDocument,
    position: vscode.Position,
    reason: string,
): vscode.WorkspaceEdit {
    monaco.editor
        .getEditors()
        .find((e) => e.getModel()?.uri.toString() === document.uri.toString())
        ?.getContribution<MessageController>('editor.contrib.messageController')
        ?.showMessage(reason, {
            column: position.character + 1,
            lineNumber: position.line + 1,
        });
    return new vscode.WorkspaceEdit();
}

const middleware = (
    monaco: Monaco,
    serverUriOf: (uri: vscode.Uri) => string,
    docs: ReturnType<typeof serverDocs>,
    isEditorInternal: (name: string) => boolean,
): Middleware => ({
    async provideDiagnostics(document, previousResultId, token, next) {
        // Docs examples show no diagnostics: the tests that run them check
        // them.
        const uri = document instanceof vscode.Uri ? document : document.uri;
        if (isDocsExample(uri.toString())) {
            return {
                items: [],
                kind: vsdiag.DocumentDiagnosticReportKind.full,
            };
        }
        // The server has the document's text once it has answered, so the
        // checks main asks of its checker see the same text.
        const report = await next(document, previousResultId, token);
        const textDocument =
            document instanceof vscode.Uri
                ? vscode.workspace.textDocuments.find(
                      (d) => d.uri.toString() === document.toString(),
                  )
                : document;
        if (
            !report ||
            report.kind !== vsdiag.DocumentDiagnosticReportKind.full ||
            !textDocument
        ) {
            return report;
        }
        // The server's own diagnostics stand whatever becomes of the label
        // checks: a report that failed would leave the last one showing.
        let tracks: vscode.Diagnostic[] = [];
        try {
            tracks = await trackDiagnostics(
                textDocument,
                serverUriOf(textDocument.uri),
            );
        } catch (error) {
            console.error('Track label checks failed:', error);
        }
        const items = report.items.filter(
            (d) =>
                !isImplicitAnyError(
                    typeof d.code === 'object' ? d.code.value : d.code,
                ),
        );
        return { ...report, items: [...items, ...tracks] };
    },
    async provideCodeActions(document, range, context, token, next) {
        const actions = (await next(document, range, context, token)) ?? [];
        // The server offers no fix for a misspelt name, though its message
        // names the one it means.
        const fixes = context.diagnostics.flatMap((diagnostic) => {
            const suggestion = SPELLING.exec(diagnostic.message)?.[1];
            if (!suggestion || !SPELLING_CODES.has(Number(diagnostic.code))) {
                return [];
            }
            const fix = new vscode.CodeAction(
                `Change spelling to '${suggestion}'`,
                vscode.CodeActionKind.QuickFix,
            );
            fix.diagnostics = [diagnostic];
            fix.isPreferred = true;
            fix.edit = new vscode.WorkspaceEdit();
            fix.edit.replace(document.uri, diagnostic.range, suggestion);
            return [fix];
        });
        return [...fixes, ...actions];
    },
    async provideCompletionItem(document, position, context, token, next) {
        const result = await next(document, position, context, token);
        const items = Array.isArray(result) ? result : result?.items;
        const kept = items?.filter(
            (item) =>
                !isEditorInternal(
                    typeof item.label === 'string'
                        ? item.label
                        : item.label.label,
                ),
        );
        const shown = kept && docs.completions(kept, document, position);
        return Array.isArray(result) || !result
            ? shown
            : new vscode.CompletionList(shown, result.isIncomplete);
    },
    async resolveCompletionItem(item, token, next) {
        const resolved = await next(item, token);
        return resolved && docs.resolved(resolved);
    },
    async provideHover(document, position, token, next) {
        const hover = await next(document, position, token);
        return hover && docs.hover(hover, document, position);
    },
    async provideSignatureHelp(document, position, context, token, next) {
        const help = await next(document, position, context, token);
        return help && docs.signatures(help, document, position);
    },
    async provideReferences(document, position, options, token, next) {
        const found = await next(document, position, options, token);
        const from = document.uri.toString();
        return found?.filter((location) =>
            isVisibleFrom(from, location.uri.toString()),
        );
    },
    async prepareRename(document, position, token, next) {
        return next(document, renameAt(document, position), token);
    },
    async provideRenameEdits(document, position, newName, token, next) {
        const edit = await next(
            document,
            renameAt(document, position),
            newName,
            token,
        );
        if (!edit) {
            return edit;
        }
        // A name the DSL declares is the DSL's own.
        if (edit.entries().some(([uri]) => !isPatchModel({ uri }))) {
            return refuseRename(
                monaco,
                document,
                position,
                'Only a name the patch declares can be renamed',
            );
        }
        // A track's name is written in its label, which takes only a track
        // name.
        const view = trackLabelView(ts, document.getText());
        const names = new Set(view.bindings.map((b) => b.nameStart));
        const renamesTrack = edit
            .get(document.uri)
            .some((e) => names.has(document.offsetAt(e.range.start)));
        const error = renamesTrack ? trackNameError(newName) : null;
        if (error !== null) {
            return refuseRename(monaco, document, position, error);
        }
        return edit;
    },
    async provideDocumentSymbols(document, token, next) {
        const symbols = await next(document, token);
        return symbols?.filter(
            (symbol) => !isEditorInternal(symbol.name),
        ) as typeof symbols;
    },
});

/** The started client and the server's name for each model. */
interface Running {
    client: MonacoLanguageClient;
    toServer: (uri: vscode.Uri) => string;
}

export interface LanguageClientOptions {
    monaco: Monaco;
    libModelUri: Uri;
    schemas: readonly ModuleSchema[];
    /** The quote style code examples in docs follow. */
    quotes: () => QuoteStyle;
}

/**
 * The previous client's shutdown. A new client connects only once it is
 * done, because a connection replaces the server any earlier one started.
 */
let previousStopped: Promise<void> = Promise.resolve();

export function startLanguageClient({
    monaco,
    libModelUri,
    schemas,
    quotes,
}: LanguageClientOptions): IDisposable {
    let disposed = false;
    let client: MonacoLanguageClient | undefined;
    let port: MessagePort | undefined;
    const registrations: IDisposable[] = [];

    // Answered from the start; what needs the running client waits for it.
    let resolveRunning: (running: Running) => void = () => {};
    const ready = new Promise<Running>((resolve) => {
        resolveRunning = resolve;
    });
    const textOf = (fileName: string) =>
        monaco.editor.getModel(monaco.Uri.parse(fileName))?.getValue() ?? '';
    setDslAnalysis({
        getLocalRefactorEdits: (fileName, ...rest) =>
            electronAPI.languageServer.refactorEdits(textOf(fileName), ...rest),
        getLocalRefactors: (fileName, ...rest) =>
            electronAPI.languageServer.refactors(textOf(fileName), ...rest),
        getSignalSites: async (fileName) => {
            const length = textOf(fileName).length;
            const { client: running, toServer } = await ready;
            const uri = toServer(vscode.Uri.parse(fileName));
            // Main reads the server's checker over a connection of its own,
            // which sees the document as the server last took it in. Any
            // request makes the server take in what the client has sent.
            await running.sendRequest(DocumentSymbolRequest.type, {
                textDocument: { uri },
            });
            const sites = await electronAPI.languageServer.signalSites(uri);
            // The server's text runs on past the patch with its
            // declarations, where no site belongs.
            return sites.filter((site) => site.start < length);
        },
    });

    const starting = previousStopped.then(async () => {
        if (disposed) {
            return;
        }
        const connection = await connect();
        port = connection.port;
        if (disposed) {
            return;
        }
        const { info } = connection;
        const documents = new ServerDocuments(info, libModelUri.toString());
        const code2Protocol = (uri: vscode.Uri): string =>
            documents.toServer(uri.toString());
        const protocol2Code = (value: string): vscode.Uri =>
            vscode.Uri.parse(documents.toModel(value));
        const names = docsNames(schemas);
        const docs = serverDocs({
            libModelUri,
            monaco,
            names,
            quotes,
            schemas,
            isServerLib: (uri) => documents.isLib(uri),
        });

        client = new MonacoLanguageClient({
            clientOptions: {
                documentSelector: [{ language: PATCH_LANGUAGE }],
                errorHandler: {
                    closed: () => ({ action: CloseAction.DoNotRestart }),
                    error: () => ({ action: ErrorAction.Continue }),
                },
                // Lets the server run the content mapper the project names.
                initializationOptions: { runExternalCode: true },
                middleware: middleware(
                    monaco,
                    code2Protocol,
                    docs,
                    editorInternalNames(
                        monaco.editor.getModel(libModelUri)?.getValue() ?? '',
                    ),
                ),
                uriConverters: { code2Protocol, protocol2Code },
            },
            messageTransports: {
                reader: new BrowserMessageReader(port),
                writer: new BrowserMessageWriter(port),
            },
            name: 'TypeScript 7',
        });
        await client.start();
        if (disposed) {
            return;
        }
        const running = client;
        registrations.push(
            registerOpenLinkCommand(monaco),
            registerDefinitionDocs(monaco, names, {
                declarationName: async (_lib, offset) =>
                    docs.declarationName(offset),
                async definitionAt(model, position) {
                    const target = definitionTarget(
                        await running.sendRequest(DefinitionRequest.type, {
                            position: {
                                character: position.column - 1,
                                line: position.lineNumber - 1,
                            },
                            textDocument: {
                                uri: code2Protocol(
                                    vscode.Uri.parse(model.uri.toString()),
                                ),
                            },
                        }),
                    );
                    const found =
                        target &&
                        monaco.editor.getModel(
                            monaco.Uri.parse(
                                protocol2Code(target.uri).toString(),
                            ),
                        );
                    if (!target || !found) {
                        return null;
                    }
                    const offsetOf = (p: { line: number; character: number }) =>
                        found.getOffsetAt({
                            column: p.character + 1,
                            lineNumber: p.line + 1,
                        });
                    return {
                        end: offsetOf(target.range.end),
                        model: found,
                        start: offsetOf(target.range.start),
                    };
                },
            }),
        );
        resolveRunning({ client: running, toServer: code2Protocol });
    });

    // A client stops only once it is running, so one disposed while it
    // starts finishes starting first.
    const stop = async () => {
        await starting.catch(() => {});
        await client?.dispose().catch(() => {});
        port?.close();
    };

    return {
        dispose() {
            disposed = true;
            setDslAnalysis(null);
            for (const registration of registrations) {
                registration.dispose();
            }
            previousStopped = stop();
        },
    };
}
