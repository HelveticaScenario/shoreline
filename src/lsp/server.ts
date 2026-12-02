import type { ModuleSchema } from '@modular/core';
import type {
    CodeActionParams,
    CompletionItem,
    CompletionParams,
    DefinitionParams,
    DidChangeTextDocumentParams,
    DidCloseTextDocumentParams,
    DidOpenTextDocumentParams,
    DocumentFormattingParams,
    DocumentHighlightParams,
    DocumentSymbolParams,
    HoverParams,
    InlayHintParams,
    PrepareRenameParams,
    ReferenceParams,
    RenameParams,
    SignatureHelpParams,
} from 'vscode-languageserver-protocol';
import type { DocsIndex } from '../shared/dsl/docsIndex';
import { handleCompletion, handleCompletionResolve } from './completions';
import { DocRewriter } from './docRewriter';
import { DocumentStore } from './documentStore';
import { formatShorelineText } from './lspHelpers';
import {
    handleDefinition,
    handleDocumentHighlight,
    handleDocumentSymbol,
    handleHover,
    handleReferences,
    handleSignatureHelp,
} from './navigation';
import type {
    CompileForRuntimeRequest,
    CompileForRuntimeResponse,
    LspStatusState,
    RunOutputHintRecord,
    ShorelineLspSettings,
    WorkspaceAssetEntry,
} from './protocol';
import { handlePrepareRename, handleRename } from './rename';
import { compilePatchForRuntime } from './runtimeCompiler';
import {
    handleCodeAction,
    handleDiagnostic,
    handleFormatting,
    handleInlayHint,
} from './serverHandlers';
import { SessionDirectory } from './sessionDir';
import { TscBridge, type JsonRpcMessage } from './tscBridge';

export interface LspTransport {
    onMessage(handler: (msg: JsonRpcMessage) => void): void;
    send(msg: JsonRpcMessage): void;
}

export interface ShorelineLspServerOptions {
    sessionDir?: string;
    tscExecutablePath?: string;
    onStatus?: (state: LspStatusState, message?: string) => void;
}

/**
 * Shoreline Language Server (`shoreline-lsp`): speaks standard LSP 3.17 to the
 * editor (over Electron `MessagePort` or `--stdio`) and orchestrates `tsc --lsp`
 * + `API.fromLSPConnection` + `@shoreline/lang` + Prettier 3.10.
 */
export class ShorelineLspServer {
    readonly sessionDir: SessionDirectory;
    readonly bridge: TscBridge;
    private readonly docRewriter = new DocRewriter();
    private readonly docs: DocumentStore;

    private transport: LspTransport | null = null;
    private serverNextId = 100_000;
    private readonly inFlight = new Map<string | number, AbortController>();

    private schemas: readonly ModuleSchema[] = [];
    private midiDevices: readonly string[] = [];
    private assets: readonly WorkspaceAssetEntry[] = [];
    private runResults = new Map<string, readonly RunOutputHintRecord[]>();
    private settings: ShorelineLspSettings = {
        printWidth: 60,
        semi: false,
        shorelineQuoteStyle: 'single',
        shorelineWetSameLine: true,
        tabWidth: 2,
        trailingComma: 'all',
    };

    constructor(options: ShorelineLspServerOptions = {}) {
        this.sessionDir = new SessionDirectory(options.sessionDir);
        this.bridge = new TscBridge({
            executablePath: options.tscExecutablePath,
            onRecovered: () => {
                this.sendClientRequest('workspace/diagnostic/refresh', null);
                this.sendClientRequest('workspace/inlayHint/refresh', null);
            },
            onStatus: options.onStatus,
            rootDir: this.sessionDir.paths.root,
            rootUri: this.sessionDir.paths.rootUri,
        });
        this.docs = new DocumentStore(this.sessionDir, this.bridge);
    }

    attachTransport(transport: LspTransport): void {
        this.transport = transport;
        transport.onMessage((msg) => {
            void this.handleMessage(msg);
        });
    }

    async updateDeclarations(
        libSource: string,
        docsIndex: DocsIndex,
        schemas: readonly ModuleSchema[],
    ): Promise<void> {
        this.schemas = schemas;
        this.sessionDir.updateDeclarations(libSource, docsIndex);
        this.docRewriter.update({ docsIndex, libSource, schemas });
        await this.bridge.notifyFileChanged(this.sessionDir.paths.libUri);
        this.sendClientRequest('workspace/diagnostic/refresh', null);
    }

    updateMidiDevices(devices: readonly string[]): void {
        this.midiDevices = devices;
    }

    updateAssets(assets: readonly WorkspaceAssetEntry[]): void {
        this.assets = assets;
    }

    updateRunResults(
        uri: string,
        records: readonly RunOutputHintRecord[],
    ): void {
        this.runResults.set(uri, records);
        this.sendClientRequest('workspace/inlayHint/refresh', null);
    }

    updateSettings(settings: ShorelineLspSettings): void {
        this.settings = { ...this.settings, ...settings };
    }

    async compileForRuntime(
        req: CompileForRuntimeRequest,
    ): Promise<CompileForRuntimeResponse> {
        return compilePatchForRuntime(this.docs, this.bridge, req);
    }

    private sendClientRequest(method: string, params: unknown): void {
        this.transport?.send({
            id: this.serverNextId++,
            jsonrpc: '2.0',
            method,
            params,
        });
    }

    private async handleMessage(msg: JsonRpcMessage): Promise<void> {
        if (!msg.method) {
            return;
        }
        if (msg.method === '$/cancelRequest') {
            const cancelId = (msg.params as { id?: string | number })?.id;
            if (cancelId !== undefined) {
                this.inFlight.get(cancelId)?.abort();
                this.inFlight.delete(cancelId);
            }
            return;
        }
        if (msg.id === undefined || msg.id === null) {
            try {
                await this.handleNotification(msg.method, msg.params);
            } catch {
                // Notifications never reply.
            }
            return;
        }

        const reqId = msg.id;
        const controller = new AbortController();
        this.inFlight.set(reqId, controller);
        try {
            const result = await this.handleRequest(
                msg.method,
                msg.params,
                controller.signal,
            );
            this.transport?.send({
                id: reqId,
                jsonrpc: '2.0',
                result: result === undefined ? null : result,
            });
        } catch (err) {
            const e = err as Error & { code?: number };
            this.transport?.send({
                error: {
                    code: e.code ?? -32603,
                    message: e.message ?? String(err),
                },
                id: reqId,
                jsonrpc: '2.0',
            });
        } finally {
            this.inFlight.delete(reqId);
        }
    }

    private async handleNotification(
        method: string,
        params: unknown,
    ): Promise<void> {
        switch (method) {
            case 'initialized':
                await this.bridge.start();
                return;
            case 'exit':
                await this.dispose();
                return;
            case 'textDocument/didOpen':
                await this.docs.onDidOpen(params as DidOpenTextDocumentParams);
                return;
            case 'textDocument/didChange':
                await this.docs.onDidChange(
                    params as DidChangeTextDocumentParams,
                );
                return;
            case 'textDocument/didClose': {
                const p = params as DidCloseTextDocumentParams;
                this.runResults.delete(p.textDocument.uri);
                await this.docs.onDidClose(p);
                return;
            }
            case 'shoreline/configure': {
                const cfg = params as {
                    libSource?: string;
                    docsIndex?: DocsIndex;
                    schemas?: readonly ModuleSchema[];
                    midiDevices?: readonly string[];
                    assets?: readonly WorkspaceAssetEntry[];
                    settings?: ShorelineLspSettings;
                };
                if (cfg.settings) {
                    this.updateSettings(cfg.settings);
                }
                if (cfg.midiDevices) {
                    this.updateMidiDevices(cfg.midiDevices);
                }
                if (cfg.assets) {
                    this.updateAssets(cfg.assets);
                }
                if (cfg.libSource !== undefined) {
                    await this.updateDeclarations(
                        cfg.libSource,
                        cfg.docsIndex ?? { bySymbol: {}, entries: [] },
                        cfg.schemas ?? [],
                    );
                }
                return;
            }
            case 'shoreline/runResults': {
                const p = params as {
                    uri: string;
                    records: readonly RunOutputHintRecord[];
                };
                this.updateRunResults(p.uri, p.records);
                return;
            }
        }
    }

    private navDeps() {
        return {
            bridge: this.bridge,
            docRewriter: this.docRewriter,
            docs: this.docs,
            getQuoteStyle: () => this.settings.shorelineQuoteStyle ?? 'single',
            libUri: this.sessionDir.paths.libUri,
        };
    }

    private compDeps() {
        return {
            ...this.navDeps(),
            getAssets: () => this.assets,
            getMidiDevices: () => this.midiDevices,
        };
    }

    private renameDeps() {
        return {
            bridge: this.bridge,
            docs: this.docs,
            libPath: this.sessionDir.paths.libPath,
        };
    }

    private async handleRequest(
        method: string,
        params: unknown,
        signal: AbortSignal,
    ): Promise<unknown> {
        switch (method) {
            case 'initialize':
                await this.bridge.start();
                return {
                    capabilities: {
                        codeActionProvider: {
                            codeActionKinds: [
                                'quickfix',
                                'refactor.extract.constant',
                                'refactor.extract.function',
                                'refactor.inline.variable',
                            ],
                        },
                        completionProvider: {
                            resolveProvider: true,
                            triggerCharacters: ['.', '"', "'", '/', '$', '#'],
                        },
                        definitionProvider: true,
                        diagnosticProvider: {
                            interFileDependencies: false,
                            workspaceDiagnostics: false,
                        },
                        documentFormattingProvider: true,
                        documentHighlightProvider: true,
                        documentSymbolProvider: true,
                        hoverProvider: true,
                        inlayHintProvider: true,
                        positionEncoding: 'utf-16',
                        referencesProvider: true,
                        renameProvider: { prepareProvider: true },
                        signatureHelpProvider: {
                            triggerCharacters: ['(', ','],
                        },
                        textDocumentSync: { change: 2, openClose: true },
                    },
                    serverInfo: { name: 'shoreline-lsp', version: '1.0.0' },
                };
            case 'shutdown':
                await this.dispose();
                return null;
            case 'textDocument/diagnostic':
                return this.onDiagnostic(
                    params as { textDocument: { uri: string } },
                    signal,
                );
            case 'textDocument/completion':
                return handleCompletion(
                    this.compDeps(),
                    params as CompletionParams,
                    signal,
                );
            case 'completionItem/resolve':
                return handleCompletionResolve(
                    this.compDeps(),
                    params as CompletionItem,
                    signal,
                );
            case 'textDocument/hover':
                return handleHover(
                    this.navDeps(),
                    params as HoverParams,
                    signal,
                );
            case 'textDocument/signatureHelp':
                return handleSignatureHelp(
                    this.navDeps(),
                    params as SignatureHelpParams,
                    signal,
                );
            case 'textDocument/definition':
                return handleDefinition(
                    this.navDeps(),
                    params as DefinitionParams,
                    signal,
                );
            case 'textDocument/references':
                return handleReferences(
                    this.navDeps(),
                    params as ReferenceParams,
                    signal,
                );
            case 'textDocument/documentHighlight':
                return handleDocumentHighlight(
                    this.navDeps(),
                    params as DocumentHighlightParams,
                    signal,
                );
            case 'textDocument/documentSymbol':
                return handleDocumentSymbol(
                    this.navDeps(),
                    params as DocumentSymbolParams,
                    signal,
                );
            case 'textDocument/prepareRename':
                return handlePrepareRename(
                    this.renameDeps(),
                    params as PrepareRenameParams,
                    signal,
                );
            case 'textDocument/rename':
                return handleRename(
                    this.renameDeps(),
                    params as RenameParams,
                    signal,
                );
            case 'textDocument/codeAction':
                return this.onCodeAction(params as CodeActionParams);
            case 'textDocument/inlayHint':
                return this.onInlayHint(params as InlayHintParams);
            case 'textDocument/formatting':
                return this.onFormatting(params as DocumentFormattingParams);
            case 'shoreline/formatText': {
                const p = params as {
                    text: string;
                    settings?: ShorelineLspSettings;
                };
                return {
                    text: await formatShorelineText(p.text, {
                        ...this.settings,
                        ...p.settings,
                    }),
                };
            }
            case 'shoreline/compileForRuntime':
                return this.compileForRuntime(
                    params as CompileForRuntimeRequest,
                );
            default: {
                const err = new Error(
                    `Method not found: ${method}`,
                ) as Error & {
                    code?: number;
                };
                err.code = -32601;
                throw err;
            }
        }
    }

    private handlerDeps() {
        return {
            bridge: this.bridge,
            docs: this.docs,
            getRunResults: (uri: string) => this.runResults.get(uri) ?? [],
            getSchemas: () => this.schemas,
            getSettings: () => this.settings,
            libPath: this.sessionDir.paths.libPath,
        };
    }

    private onDiagnostic(
        params: { textDocument: { uri: string } },
        signal: AbortSignal,
    ) {
        return handleDiagnostic(this.handlerDeps(), params, signal);
    }

    private onCodeAction(params: CodeActionParams) {
        return handleCodeAction(this.handlerDeps(), params);
    }

    private onInlayHint(params: InlayHintParams) {
        return handleInlayHint(this.handlerDeps(), params);
    }

    private onFormatting(params: DocumentFormattingParams) {
        return handleFormatting(this.handlerDeps(), params);
    }

    async dispose(): Promise<void> {
        for (const ctrl of this.inFlight.values()) {
            ctrl.abort();
        }
        this.inFlight.clear();
        await this.bridge.dispose();
        this.sessionDir.cleanup();
    }
}
