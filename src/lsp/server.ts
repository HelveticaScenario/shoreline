import type { ModuleSchema } from '@modular/core';
import {
    ErrorCodes,
    ResponseError,
    type DidChangeTextDocumentParams,
    type DidCloseTextDocumentParams,
    type DidOpenTextDocumentParams,
} from 'vscode-languageserver-protocol';
import type { TranspileResult } from '@shoreline/lang';
import type { DocsIndex } from '../shared/dsl/docsIndex';
import type { TypeCheckerState } from '../shared/languageTooling';
import { createCheckerAccess } from './checker';
import { ClientSession, type LspTransport } from './clientSession';
import { readExpectedTypes } from './expectedTypeReader';
import { DocRewriter } from './docRewriter';
import { DocumentStore } from './documentStore';
import { runOnOneText } from './oneTextRequest';
import type {
    CompileForRuntimeRequest,
    RunRecords,
    SongContext,
    WorkspaceAssetEntry,
} from './protocol';
import {
    resolvePrettierOptions,
    type ResolvedPrettierOptions,
} from '../shared/dsl/prettierOptions';
import { compilePatchForRuntime } from './runtimeCompiler';
import {
    INITIALIZE_RESULT,
    REQUEST_HANDLERS,
    TEXT_METHODS,
} from './serverMethods';
import type { ServerServices } from './serverServices';
import { SessionDirectory } from './sessionDir';
import { SongDocuments } from './song/songDocuments';
import { handleSongRequest } from './song/songHandlers';
import { TscBridge } from './tscBridge';

export interface ShorelineLspServerOptions {
    sessionDir?: string;
    tscExecutablePath?: string;
    onStatus?: (state: TypeCheckerState, message?: string) => void;
    /** The client sent `exit`, after `shutdown` or without it. */
    onExit?: (afterShutdown: boolean) => void;
}

/** Longer than reading them takes; an edit cancels it, so nothing waits long. */
const EXPECTED_TYPES_TIMEOUT_MS = 10_000;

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
    private readonly songs: SongDocuments;
    private readonly services: ServerServices;

    private session: ClientSession | null = null;

    private schemas: readonly ModuleSchema[] = [];
    private midiInputs: readonly string[] = [];
    private assets: readonly WorkspaceAssetEntry[] = [];
    private readonly runRecords = new Map<string, RunRecords>();
    /** The opening of each patch that its last run compiled. */
    private readonly runOpenings = new Map<string, symbol>();
    private hadClient = false;
    private settings = resolvePrettierOptions();

    constructor(private readonly options: ShorelineLspServerOptions = {}) {
        this.sessionDir = new SessionDirectory(options.sessionDir);
        this.bridge = new TscBridge({
            beforeSpawn: () => this.sessionDir.restore(),
            executablePath: options.tscExecutablePath,
            onRecovered: () => {
                void this.docs.settleAll().then(() => this.refreshClient());
            },
            onStatus: (state, message) => {
                options.onStatus?.(state, message);
                if (state === 'ready') {
                    void this.docs.settleAll().then((changed) => {
                        if (changed) {
                            this.refreshClient();
                        }
                    });
                }
            },
            rootDir: this.sessionDir.paths.root,
            rootUri: this.sessionDir.paths.rootUri,
        });
        this.docs = new DocumentStore(this.sessionDir, this.bridge);
        this.songs = new SongDocuments(this.sessionDir, this.bridge);
        this.docs.readExpectedTypes = (doc, signal) =>
            this.services.checker.withChecker(
                doc,
                { signal, timeoutMs: EXPECTED_TYPES_TIMEOUT_MS },
                (context) => readExpectedTypes(context, doc),
            );
        this.services = {
            bridge: this.bridge,
            checker: createCheckerAccess(this.bridge, this.docs),
            docRewriter: this.docRewriter,
            docs: this.docs,
            getAssets: () => this.assets,
            getMidiInputs: () => this.midiInputs,
            getRunRecords: (uri) => {
                this.dropLostRunRecords(uri);
                return this.runRecords.get(uri) ?? null;
            },
            getSchemas: () => this.schemas,
            getSettings: () => this.settings,
            paths: this.sessionDir.paths,
        };
    }

    /** Serves a client over `transport`, in place of the one before it. */
    attachTransport(transport: LspTransport): void {
        this.session?.close();
        const session = new ClientSession(transport, {
            ended: () => this.forgetClient(),
            exited: (afterShutdown) => this.options.onExit?.(afterShutdown),
            notification: (method, params) =>
                this.handleNotification(method, params),
            request: (method, params, signal) =>
                this.handleRequest(method, params, signal),
        });
        this.session = session;
    }

    private forgetClient(): void {
        this.hadClient = true;
        this.docs.closeAll();
        this.songs.closeAll();
        this.runRecords.clear();
    }

    updateDeclarations(
        libSource: string,
        docsIndex: DocsIndex,
        schemas: readonly ModuleSchema[],
    ): void {
        this.schemas = schemas;
        this.sessionDir.updateDeclarations(libSource);
        this.docRewriter.update({ docsIndex, libSource, schemas });
        this.bridge.notifyFileChanged(this.sessionDir.paths.libUri);
        this.refreshClient();
    }

    updateMidiInputs(inputs: readonly string[]): void {
        this.midiInputs = this.songs.midiInputs = inputs;
    }

    updateAssets(assets: readonly WorkspaceAssetEntry[]): void {
        this.assets = assets;
    }

    updateRunRecords(records: RunRecords): void {
        if (!this.mayBeOfOpenText(records.uri)) {
            return;
        }
        this.runRecords.set(records.uri, records);
        this.dropLostRunRecords(records.uri);
        this.session?.request('workspace/inlayHint/refresh');
    }

    /** What the cues of a song script can name; its diagnostics follow. */
    updateSongContext(context: SongContext): void {
        this.songs.setContext(context);
        this.session?.request('workspace/diagnostic/refresh');
    }

    /** Replaces every setting. */
    updateSettings(settings: ResolvedPrettierOptions): void {
        this.settings = settings;
    }

    compileForRuntime(req: CompileForRuntimeRequest): Promise<TranspileResult> {
        const opening = req.uri && this.docs.get(req.uri)?.opening;
        if (req.uri && opening) {
            this.runOpenings.set(req.uri, opening);
        }
        return compilePatchForRuntime(this.services, req);
    }

    /**
     * Whether a run of `uri` that ends now can be of the text open there.
     * Versions start over with each opening, so they do not tell.
     */
    private mayBeOfOpenText(uri: string): boolean {
        const opening = this.docs.get(uri)?.opening;
        const ofRun = this.runOpenings.get(uri);
        if (opening && ofRun) {
            return opening === ofRun;
        }
        // Main sends the last run to a new server before a patch opens there.
        return opening !== undefined || (!ofRun && !this.hadClient);
    }

    private refreshClient(): void {
        this.session?.request('workspace/diagnostic/refresh');
        this.session?.request('workspace/inlayHint/refresh');
    }

    /** Drops the records of a run whose text an open document is too far from. */
    private dropLostRunRecords(uri: string): void {
        const records = this.runRecords.get(uri);
        if (
            records &&
            this.docs.get(uri) &&
            !this.docs.canFollow(uri, records.version)
        ) {
            this.runRecords.delete(uri);
        }
    }

    private handleNotification(method: string, params: unknown): void {
        if (this.songs.handleNotification(method, params)) {
            return;
        }
        switch (method) {
            case 'textDocument/didOpen': {
                const p = params as DidOpenTextDocumentParams;
                this.docs.onDidOpen(p);
                this.dropLostRunRecords(p.textDocument.uri);
                return;
            }
            case 'textDocument/didChange':
                this.docs.onDidChange(params as DidChangeTextDocumentParams);
                return;
            case 'textDocument/didClose': {
                const p = params as DidCloseTextDocumentParams;
                this.runRecords.delete(p.textDocument.uri);
                this.docs.onDidClose(p);
                return;
            }
        }
    }

    private async handleRequest(
        method: string,
        params: unknown,
        signal: AbortSignal,
    ): Promise<unknown> {
        if (method === 'initialize') {
            // Syntax errors and formatting work while the type checker starts,
            // and without it, so no client waits for it here.
            this.bridge.start().catch(() => {});
            return INITIALIZE_RESULT;
        }
        const song = handleSongRequest(this.songs, method, params, signal);
        if (song) {
            return song;
        }
        const handler = Object.hasOwn(REQUEST_HANDLERS, method)
            ? REQUEST_HANDLERS[method]
            : undefined;
        if (!handler) {
            throw new ResponseError(
                ErrorCodes.MethodNotFound,
                `Method not found: ${method}`,
            );
        }
        const run = () => handler({ services: this.services, signal }, params);
        const uri = (params as { textDocument?: { uri: string } } | null)
            ?.textDocument?.uri;
        if (uri === undefined) {
            return run();
        }
        return runOnOneText(
            this.docs,
            uri,
            run,
            signal,
            !TEXT_METHODS.has(method),
        );
    }

    async dispose(): Promise<void> {
        this.session?.close();
        await this.bridge.dispose();
        this.sessionDir.cleanup();
    }
}
