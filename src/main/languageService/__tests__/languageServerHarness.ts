import schemas from '@modular/core/schemas.json';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import { ShorelineLspServer } from '../../../lsp/server';
import type { JsonRpcMessage } from '../../../lsp/tscBridge';
import { buildDocsIndex } from '../../../shared/dsl/docsIndex';
import { buildLibSource } from '../../dsl/typescriptLibGen';

export interface TestServer {
    open(code: string): Promise<string>;
    diagnostics(uri: string): Promise<Diagnostic[]>;
    close(): Promise<void>;
}

export async function startServer(): Promise<TestServer> {
    const server = new ShorelineLspServer();
    let incoming: ((msg: JsonRpcMessage) => void) | null = null;
    let nextId = 1;
    let docCount = 0;
    const pending = new Map<
        number,
        { resolve: (v: unknown) => void; reject: (e: Error) => void }
    >();

    server.attachTransport({
        onMessage(handler) {
            incoming = handler;
        },
        send(msg) {
            if (msg.id !== undefined && msg.method === undefined) {
                const slot = pending.get(Number(msg.id));
                if (slot) {
                    pending.delete(Number(msg.id));
                    if (msg.error) {
                        slot.reject(new Error(msg.error.message));
                    } else {
                        slot.resolve(msg.result);
                    }
                }
            }
        },
    });

    const request = <T = unknown>(
        method: string,
        params?: unknown,
    ): Promise<T> => {
        const id = nextId++;
        return new Promise<T>((resolve, reject) => {
            pending.set(id, {
                reject,
                resolve: resolve as (v: unknown) => void,
            });
            incoming?.({ id, jsonrpc: '2.0', method, params });
        });
    };

    const notify = (method: string, params?: unknown) => {
        incoming?.({ jsonrpc: '2.0', method, params });
    };

    const libSource = buildLibSource(schemas);
    const docsIndex = buildDocsIndex(libSource, schemas);
    await server.updateDeclarations(libSource, docsIndex, schemas);
    await request('initialize', { capabilities: {}, processId: process.pid });
    notify('initialized', {});

    return {
        async close() {
            await server.dispose();
        },
        async diagnostics(uri: string) {
            const report = await request<{ items: Diagnostic[] }>(
                'textDocument/diagnostic',
                { textDocument: { uri } },
            );
            return report?.items ?? [];
        },
        async open(code: string) {
            const uri = `file:///test-patch-${++docCount}.sl`;
            notify('textDocument/didOpen', {
                textDocument: {
                    languageId: 'shoreline',
                    text: code,
                    uri,
                    version: 1,
                },
            });
            return uri;
        },
    };
}
