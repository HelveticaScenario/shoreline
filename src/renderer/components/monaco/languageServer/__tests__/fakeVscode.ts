/**
 * A `vscode` module for the real language client to run on: the real data
 * types, and an editor that only records what is registered with it.
 */
import { createRequire } from 'node:module';
import Module from 'node:module';
import { Emitter } from '@codingame/monaco-vscode-api/vscode/vs/base/common/event';
import { CancellationTokenSource } from '@codingame/monaco-vscode-api/vscode/vs/base/common/cancellation';
import { CancellationError } from '@codingame/monaco-vscode-api/vscode/vs/base/common/errors';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import * as types from '@codingame/monaco-vscode-api/vscode/vs/workbench/api/common/extHostTypes';
import type * as vscode from 'vscode';
import type * as LanguageClientModule from 'vscode-languageclient';
import type {
    LanguageClientOptions,
    MessageTransports,
} from 'vscode-languageclient';
import { PATCH_LANGUAGE } from '../../patchLanguage';

/** A provider method, whatever its feature. */
// oxlint-disable-next-line typescript/no-explicit-any
type Provider = Record<string, (...args: any[]) => any>;

const opened = new Emitter<vscode.TextDocument>();
const closed = new Emitter<vscode.TextDocument>();
const changed = new Emitter<vscode.TextDocumentChangeEvent>();

const visible = new Emitter<readonly { document: vscode.TextDocument }[]>();

const documents: vscode.TextDocument[] = [];
/** The providers registered, by the name of their `register` function. */
const registered = new Map<string, Provider[]>();
/** The most providers each feature has had at once. */
const highest = new Map<string, number>();
const executedCommands: unknown[][] = [];

/** Every `languages.register*` function. */
const languages = new Proxy(
    {
        createDiagnosticCollection: () => ({
            clear() {},
            delete() {},
            dispose() {},
            set() {},
        }),
        match: (_selector: unknown, document: vscode.TextDocument) =>
            document.languageId === PATCH_LANGUAGE ? 10 : 0,
    } as Record<string, unknown>,
    {
        get: (known, name: string) =>
            known[name] ??
            ((...args: unknown[]) => {
                const provider = args.find(
                    (arg, i) => i > 0 && typeof arg === 'object',
                ) as Provider;
                const now = [...(registered.get(name) ?? []), provider];
                registered.set(name, now);
                highest.set(name, Math.max(highest.get(name) ?? 0, now.length));
                return new types.Disposable(() => {
                    registered.set(
                        name,
                        registered.get(name)!.filter((p) => p !== provider),
                    );
                });
            }),
    },
);

const noEvent = () => new types.Disposable(() => {});

const module = {
    ...types,
    CancellationError,
    CancellationTokenSource,
    EventEmitter: Emitter,
    LogLevel: { Debug: 2, Error: 5, Info: 3, Off: 0, Trace: 1, Warning: 4 },
    Uri: URI,
    commands: {
        executeCommand: async (...args: unknown[]) => {
            executedCommands.push(args);
        },
        registerCommand: noEvent,
    },
    env: { appName: 'Shoreline', language: 'en' },
    extensions: { getExtension: () => undefined },
    languages,
    window: {
        activeTextEditor: undefined,
        createOutputChannel: () => ({
            append() {},
            appendLine() {},
            debug() {},
            dispose() {},
            error() {},
            info() {},
            logLevel: 0,
            onDidChangeLogLevel: noEvent,
            trace() {},
            warn() {},
        }),
        onDidChangeActiveTextEditor: noEvent,
        onDidChangeVisibleTextEditors: visible.event,
        showErrorMessage: async () => undefined,
        tabGroups: { all: [], onDidChangeTabs: noEvent },
        /** Every open document is on screen. */
        get visibleTextEditors() {
            return documents.map((document) => ({ document }));
        },
    },
    workspace: {
        getConfiguration: () => ({
            get: (_key: string, value: unknown) => value,
        }),
        notebookDocuments: [],
        onDidChangeConfiguration: noEvent,
        onDidChangeTextDocument: changed.event,
        onDidChangeWorkspaceFolders: noEvent,
        onDidCloseNotebookDocument: noEvent,
        onDidCloseTextDocument: closed.event,
        onDidOpenNotebookDocument: noEvent,
        onDidOpenTextDocument: opened.event,
        onDidSaveTextDocument: noEvent,
        registerTextDocumentContentProvider: noEvent,
        textDocuments: documents,
        workspaceFolders: undefined,
    },
};

class FakeDocument {
    readonly languageId = PATCH_LANGUAGE;
    readonly uri: vscode.Uri;
    version = 1;

    constructor(
        uri: string,
        private text: string,
    ) {
        this.uri = URI.parse(uri) as unknown as vscode.Uri;
    }

    getText(): string {
        return this.text;
    }

    get lineCount(): number {
        return this.text.split('\n').length;
    }

    lineAt(line: number): { text: string } {
        return { text: this.text.split('\n')[line] };
    }

    /** Types `text` at the start. */
    insert(text: string): void {
        this.text = text + this.text;
        this.version++;
    }

    getWordRangeAtPosition(position: vscode.Position): vscode.Range {
        return new types.Range(position, position) as unknown as vscode.Range;
    }
}

export const fakeVscode = {
    executedCommands,
    module,
    /** The one registered provider of a feature, such as `Hover`. */
    provider(feature: string): Provider {
        const found = registered.get(`register${feature}Provider`) ?? [];
        if (found.length !== 1) {
            throw new Error(`${found.length} ${feature} providers`);
        }
        return found[0];
    },
    /** How many providers each feature has, for features with any. */
    registeredCounts(): Record<string, number> {
        return Object.fromEntries(
            [...registered]
                .map(([name, providers]) => [name, providers.length] as const)
                .filter(([, count]) => count > 0),
        );
    },
    /** The most providers of a feature, such as `Hover`, registered at once. */
    highestCount(feature: string): number {
        return highest.get(`register${feature}Provider`) ?? 0;
    },
    openDocument(uri: string, text: string): vscode.TextDocument {
        const document = new FakeDocument(
            uri,
            text,
        ) as unknown as vscode.TextDocument;
        documents.push(document);
        visible.fire(module.window.visibleTextEditors);
        opened.fire(document);
        return document;
    },
    /** Types `text` at the start of `document`. */
    type(document: vscode.TextDocument, text: string): void {
        (document as unknown as FakeDocument).insert(text);
        const start = new types.Position(0, 0);
        changed.fire({
            contentChanges: [
                {
                    range: new types.Range(start, start),
                    rangeLength: 0,
                    rangeOffset: 0,
                    text,
                },
            ],
            document,
            reason: undefined,
        } as unknown as vscode.TextDocumentChangeEvent);
    },
    closeDocument(document: vscode.TextDocument): void {
        documents.splice(documents.indexOf(document), 1);
        visible.fire(module.window.visibleTextEditors);
        closed.fire(document);
    },
    reset(): void {
        documents.length = 0;
        executedCommands.length = 0;
        highest.clear();
    },
};

let languageClient: typeof LanguageClientModule | null = null;

/** The real `vscode-languageclient` on {@link fakeVscode}. */
export function loadLanguageClient(): typeof LanguageClientModule {
    if (languageClient) {
        return languageClient;
    }
    const loader = Module as unknown as {
        _load: (id: string, ...rest: unknown[]) => unknown;
    };
    const load = loader._load;
    loader._load = (id, ...rest) =>
        id === 'vscode' ? module : load(id, ...rest);
    try {
        // Its Node entry differs from the browser's only in the transports it
        // adds, which go unused.
        const loaded: typeof LanguageClientModule = createRequire(
            import.meta.url,
        )('vscode-languageclient/node');
        languageClient = loaded;
        return loaded;
    } finally {
        loader._load = load;
    }
}

/** `monaco-languageclient`'s client, on the same `vscode-languageclient`. */
export function loadMonacoLanguageClient() {
    const { BaseLanguageClient } = loadLanguageClient();
    return {
        MonacoLanguageClient: class extends BaseLanguageClient {
            private readonly messageTransports: MessageTransports;

            constructor(options: {
                name: string;
                clientOptions: LanguageClientOptions;
                messageTransports: MessageTransports;
            }) {
                super(options.name, options.name, options.clientOptions);
                this.messageTransports = options.messageTransports;
            }

            protected override async createMessageTransports() {
                return this.messageTransports;
            }
        },
    };
}
