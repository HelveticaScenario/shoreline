import type { ModuleSchema } from '@modular/core';
import schemasJson from '../../../crates/modular/schemas.json';
import { buildLibSource } from '../../main/dsl/typescriptLibGen';
import { buildDocsIndex } from '../../shared/dsl/docsIndex';
import type { JsonRpcMessage } from '../framedJsonRpc';
import { ShorelineLspServer } from '../server';

const schemas = schemasJson as unknown as ModuleSchema[];
let cachedLib: {
    libSource: string;
    docsIndex: ReturnType<typeof buildDocsIndex>;
} | null = null;

export function getRealDeclarations() {
    if (!cachedLib) {
        const libSource = buildLibSource(schemasJson);
        const docsIndex = buildDocsIndex(libSource, schemas);
        cachedLib = { docsIndex, libSource };
    }
    return { ...cachedLib, schemas };
}

export interface LspTestClient {
    server: ShorelineLspServer;
    request<T = unknown>(method: string, params?: unknown): Promise<T>;
    notify(method: string, params?: unknown): void;
    open(uri: string, text: string, version?: number): void;
    change(uri: string, text: string, version: number): void;
    close(uri: string): void;
    dispose(): Promise<void>;
}

/**
 * Starts a real `ShorelineLspServer` backed by the native TypeScript 7.1 `tsc --lsp`
 * process and `API.fromLSPConnection` using the real generated `shoreline.d.ts`
 * and module schemas.
 */
export async function createLspTestClient(): Promise<LspTestClient> {
    const server = new ShorelineLspServer();
    let nextId = 1;
    const pending = new Map<
        number,
        { resolve: (v: unknown) => void; reject: (e: Error) => void }
    >();
    const serverHandlers: ((msg: JsonRpcMessage) => void)[] = [];

    server.attachTransport({
        onMessage(handler) {
            serverHandlers.push(handler);
        },
        send(msg) {
            if (msg.id !== undefined && msg.id !== null && !msg.method) {
                const entry = pending.get(Number(msg.id));
                if (!entry) {
                    return;
                }
                pending.delete(Number(msg.id));
                if (msg.error) {
                    const err = new Error(msg.error.message) as Error & {
                        code?: number;
                    };
                    err.code = msg.error.code;
                    entry.reject(err);
                } else {
                    entry.resolve(msg.result);
                }
            }
        },
    });

    const deliver = (msg: JsonRpcMessage) => {
        for (const h of serverHandlers) {
            h(msg);
        }
    };

    const request = <T = unknown>(
        method: string,
        params: unknown = {},
    ): Promise<T> => {
        const id = nextId++;
        return new Promise<T>((resolve, reject) => {
            pending.set(id, {
                reject,
                resolve: (v) => resolve(v as T),
            });
            deliver({ id, jsonrpc: '2.0', method, params });
        });
    };

    const notify = (method: string, params: unknown = {}) => {
        deliver({ jsonrpc: '2.0', method, params });
    };

    const { libSource, docsIndex } = getRealDeclarations();
    await request('initialize', { capabilities: {}, processId: process.pid });
    notify('initialized', {});
    await server.updateDeclarations(libSource, docsIndex, schemas);

    return {
        change(uri, text, version) {
            notify('textDocument/didChange', {
                contentChanges: [{ text }],
                textDocument: { uri, version },
            });
        },
        close(uri) {
            notify('textDocument/didClose', { textDocument: { uri } });
        },
        async dispose() {
            await server.dispose();
        },
        notify,
        open(uri, text, version = 1) {
            notify('textDocument/didOpen', {
                textDocument: {
                    languageId: 'shoreline',
                    text,
                    uri,
                    version,
                },
            });
        },
        request,
        server,
    };
}
