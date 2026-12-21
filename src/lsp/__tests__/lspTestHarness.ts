import { vi } from 'vitest';
import type { ModuleSchema } from '@modular/core';
import type {
    CodeAction,
    Diagnostic,
    Range,
    TextEdit,
} from 'vscode-languageserver-protocol';
import { compiledPatch, LineIndex, type CompileResult } from '@shoreline/lang';
import schemasJson from '../../../crates/modular/schemas.json';
import { buildDeclarations } from '../../main/dsl/typescriptLibGen';
import type { JsonRpcMessage } from '../framedJsonRpc';
import { ShorelineLspServer, type ShorelineLspServerOptions } from '../server';
import { lowerForRun } from './tscCompiler';

const schemas = schemasJson as unknown as ModuleSchema[];
let declarations: ReturnType<typeof buildDeclarations> | null = null;

export function getRealDeclarations() {
    declarations ??= buildDeclarations(schemasJson);
    return { ...declarations, schemas };
}

type ContentChange = { range?: Range; text: string };

/** An LSP client, over whatever carries its messages. */
export interface RpcTestClient {
    request<T = any>(method: string, params?: unknown): Promise<T>;
    /** Asks `method`, and gives its id to cancel it by. */
    start<T = any>(
        method: string,
        params?: unknown,
    ): { id: number; result: Promise<T> };
    cancel(id: number): void;
    notify(method: string, params?: unknown): void;
    open(uri: string, text: string, version?: number): void;
    /** The text and version last opened or changed under `uri`. */
    document(uri: string): { text: string; version: number };
    diagnostics(uri: string): Promise<Diagnostic[]>;
    /** Replaces the whole text. */
    change(uri: string, text: string, version: number): void;
    /** Sends `changes` as an editor does, and makes them in its own copy. */
    edit(uri: string, ...changes: ContentChange[]): void;
    close(uri: string): void;
    /** Everything the server sent: its replies, and its own requests. */
    readonly received: readonly JsonRpcMessage[];
}

/**
 * A client that sends its messages with `send`, and the function that takes
 * in the server's.
 */
export function createRpcTestClient(send: (msg: JsonRpcMessage) => void): {
    client: RpcTestClient;
    receive: (msg: JsonRpcMessage) => void;
    /** Rejects every request that has no reply. */
    fail: (error: Error) => void;
} {
    let nextId = 0;
    const pending = new Map<
        number,
        { resolve: (v: any) => void; reject: (e: Error) => void }
    >();
    const documents = new Map<string, { text: string; version: number }>();
    const received: JsonRpcMessage[] = [];

    const notify: RpcTestClient['notify'] = (method, params = {}) =>
        send({ jsonrpc: '2.0', method, params });
    const start: RpcTestClient['start'] = (method, params = {}) => {
        const id = nextId++;
        const result = new Promise<any>((resolve, reject) => {
            pending.set(id, { reject, resolve });
        });
        send({ id, jsonrpc: '2.0', method, params });
        return { id, result };
    };
    const request: RpcTestClient['request'] = (method, params) =>
        start(method, params).result;
    const document: RpcTestClient['document'] = (uri) => {
        const found = documents.get(uri);
        if (!found) {
            throw new Error(`${uri} is not open`);
        }
        return found;
    };
    const didChange = (
        uri: string,
        next: { text: string; version: number },
        contentChanges: ContentChange[],
    ) => {
        documents.set(uri, next);
        notify('textDocument/didChange', {
            contentChanges,
            textDocument: { uri, version: next.version },
        });
    };

    return {
        client: {
            cancel: (id) => notify('$/cancelRequest', { id }),
            change(uri, text, version) {
                didChange(uri, { text, version }, [{ text }]);
            },
            close(uri) {
                documents.delete(uri);
                notify('textDocument/didClose', { textDocument: { uri } });
            },
            async diagnostics(uri) {
                const report = await request<{ items: Diagnostic[] }>(
                    'textDocument/diagnostic',
                    { textDocument: { uri } },
                );
                return report.items;
            },
            document,
            edit(uri, ...changes) {
                const { text, version } = document(uri);
                const next = changes.reduce(
                    (before, { range, text: newText }) =>
                        range
                            ? applyEdits(before, [{ newText, range }])
                            : newText,
                    text,
                );
                didChange(uri, { text: next, version: version + 1 }, changes);
            },
            notify,
            open(uri, text, version = 1) {
                documents.set(uri, { text, version });
                notify('textDocument/didOpen', {
                    textDocument: {
                        languageId: 'shoreline',
                        text,
                        uri,
                        version,
                    },
                });
            },
            received,
            request,
            start,
        },
        fail(error) {
            for (const { reject } of pending.values()) {
                reject(error);
            }
            pending.clear();
        },
        receive(msg) {
            received.push(msg);
            if (msg.method !== undefined) {
                return;
            }
            const entry = pending.get(Number(msg.id));
            pending.delete(Number(msg.id));
            if (msg.error) {
                const { code, message } = msg.error;
                entry?.reject(Object.assign(new Error(message), { code }));
            } else {
                entry?.resolve(msg.result);
            }
        },
    };
}

/** Connects another client to `server`, as a new port does. */
export function connectTestClient(server: ShorelineLspServer): RpcTestClient & {
    /** Closes the client's end of its port. */
    disconnect(): void;
    /** Whether the server closed its end. */
    readonly closed: boolean;
} {
    let deliver: (msg: JsonRpcMessage) => void = () => {};
    let disconnect = () => {};
    let closed = false;
    const { client, receive } = createRpcTestClient((msg) => deliver(msg));
    server.attachTransport({
        close() {
            closed = true;
        },
        onClose(handler) {
            disconnect = handler;
        },
        onMessage(handler) {
            deliver = handler;
        },
        send: receive,
    });
    return {
        ...client,
        get closed() {
            return closed;
        },
        disconnect: () => disconnect(),
    };
}

/** The `initialize` handshake. */
export async function initialize(client: RpcTestClient): Promise<void> {
    await client.request('initialize', {
        capabilities: {},
        processId: process.pid,
        rootUri: null,
    });
    client.notify('initialized');
}

export interface LspTestClient extends RpcTestClient {
    server: ShorelineLspServer;
    /** Lowers `source` as the app does, and compiles it in this server. */
    compile(source: string, uri?: string): Promise<CompileResult>;
    dispose(): Promise<void>;
}

/**
 * Starts a real `ShorelineLspServer` in this process, on the native TypeScript
 * 7 checker, the real generated declarations and the module schemas.
 */
export async function createLspTestClient(
    options?: ShorelineLspServerOptions,
): Promise<LspTestClient> {
    const server = new ShorelineLspServer(options);
    const client = connectTestClient(server);
    await initialize(client);
    const { libSource, docsIndex } = getRealDeclarations();
    server.updateDeclarations(libSource, docsIndex, schemas);
    return {
        ...client,
        compile: async (source, uri) => {
            const run = lowerForRun(source);
            return 'status' in run
                ? run
                : compiledPatch(
                      run.lowered,
                      run.runTable,
                      await server.compileForRuntime({
                          requestId: 'test',
                          source: run.lowered.code,
                          type: 'compileForRuntime',
                          uri,
                      }),
                  );
        },
        dispose: () => server.dispose(),
        server,
    };
}

/** What `run` gives while the server's type checker is not ready. */
export async function whileCheckerIsDown<T>(
    { server }: LspTestClient,
    run: () => Promise<T>,
): Promise<T> {
    const down = vi
        .spyOn(server.bridge, 'getSyncedApi')
        .mockResolvedValue(null);
    try {
        return await run();
    } finally {
        down.mockRestore();
    }
}

/** `text` with `edits` applied. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
    const lines = new LineIndex(text);
    const spans = edits
        .map(({ newText, range }) => ({
            end: lines.offsetAt(range.end.line, range.end.character),
            newText,
            start: lines.offsetAt(range.start.line, range.start.character),
        }))
        .sort((a, b) => b.start - a.start);
    let out = text;
    for (const { end, newText, start } of spans) {
        out = out.slice(0, start) + newText + out.slice(end);
    }
    return out;
}

/** Applies `action` to the open document `uri`, and checks what it left. */
export async function applyCodeAction(
    client: RpcTestClient,
    uri: string,
    action: CodeAction,
): Promise<{ text: string; diagnostics: Diagnostic[] }> {
    const { text: before, version } = client.document(uri);
    const edits = (action.edit?.documentChanges ?? []).flatMap((change) => {
        if (
            !('textDocument' in change) ||
            change.textDocument.uri !== uri ||
            change.textDocument.version !== version
        ) {
            throw new Error(`The action edits something other than ${uri}`);
        }
        return change.edits as TextEdit[];
    });
    const text = applyEdits(before, edits);
    client.change(uri, text, version + 1);
    return { diagnostics: await client.diagnostics(uri), text };
}
