/**
 * A TypeScript 7 language server on the project the app writes, for tests:
 * the same config, DSL lib and content mapper, the mapper run from source
 * under tsx, and main's own API session on the server.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import schemas from '@modular/core/schemas.json';
import { buildLibSource } from '../../dsl/typescriptLibGen';
import { CheckerSession } from '../checkerSession';
import { JsonRpcConnection } from '../jsonRpc';
import { serverExecutable, writeProject } from '../serverProject';

export interface Diagnostic {
    code?: number | string;
    /** 1 for an error; hints and warnings are higher. */
    severity?: number;
    message: string;
    range: {
        start: { line: number; character: number };
        end: { line: number; character: number };
    };
}

export interface TestServer {
    /** main's API session on the server. */
    session: CheckerSession;
    /**
     * Opens `text` as a new buffer and returns its server URI once the server
     * has it, so main's API session reads it too.
     */
    open(text: string): Promise<string>;
    /** The server's diagnostics for an open buffer. */
    diagnostics(uri: string): Promise<Diagnostic[]>;
    /** Asks the server `method` with `params`. */
    request<T>(method: string, params: unknown): Promise<T>;
    close(): Promise<void>;
}

const tsx = path.resolve(__dirname, '../../../../node_modules/.bin/tsx');

export async function startServer(): Promise<TestServer> {
    const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-language-server-')),
    );
    writeProject(root, {
        libSource: buildLibSource(schemas),
        mapperExec: [tsx, path.join(__dirname, 'contentMapperEntry.ts')],
        version: '0.0.0',
    });
    const child = spawn(serverExecutable(__dirname), ['--lsp', '--stdio'], {
        cwd: root,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const connection = new JsonRpcConnection(child.stdout, child.stdin);
    connection.onRequest((method, params) =>
        method === 'workspace/configuration'
            ? (params as { items: unknown[] }).items.map(() => null)
            : null,
    );
    const rootUri = pathToFileURL(root).toString();
    await connection.sendRequest('initialize', {
        capabilities: {
            textDocument: {
                diagnostic: {},
                hover: { contentFormat: ['markdown'] },
                rename: { prepareSupport: true },
            },
        },
        initializationOptions: { runExternalCode: true },
        processId: process.pid,
        rootUri,
    });
    connection.sendNotification('initialized', {});
    const { pipe } = await connection.sendRequest<{ pipe: string }>(
        'custom/initializeAPISession',
        {},
    );
    const session = await CheckerSession.open(pipe);

    let next = 0;
    return {
        session,
        async open(text) {
            const uri = `${rootUri}/buffers/buffer-${next++}.sl`;
            connection.sendNotification('textDocument/didOpen', {
                textDocument: {
                    languageId: 'typescript',
                    text,
                    uri,
                    version: 1,
                },
            });
            await connection.sendRequest('textDocument/documentSymbol', {
                textDocument: { uri },
            });
            return uri;
        },
        async diagnostics(uri) {
            const report = await connection.sendRequest<{
                items: Diagnostic[];
            }>('textDocument/diagnostic', { textDocument: { uri } });
            return report.items;
        },
        request: (method, params) => connection.sendRequest(method, params),
        async close() {
            session.close();
            if (child.exitCode === null && child.signalCode === null) {
                const exited = new Promise<void>((resolve) =>
                    child.once('exit', () => resolve()),
                );
                // Shut down over LSP so the server closes its content mapper
                // subprocess before exiting; on Windows a hard kill leaves the
                // mapper holding `root` open as its cwd (EPERM).
                await Promise.race([
                    connection
                        .sendRequest('shutdown', null)
                        .then(() => connection.sendNotification('exit', null))
                        .catch(() => {}),
                    new Promise((resolve) => setTimeout(resolve, 2000).unref()),
                ]);
                const clean = await Promise.race([
                    exited.then(() => true),
                    new Promise<boolean>((resolve) =>
                        setTimeout(() => resolve(false), 2000).unref(),
                    ),
                ]);
                if (!clean) {
                    child.kill();
                    await exited;
                }
            }
            await fs.promises.rm(root, {
                force: true,
                maxRetries: 20,
                recursive: true,
                retryDelay: 100,
            });
        },
    };
}
