import { type ChildProcess, spawn } from 'node:child_process';
import * as os from 'node:os';
import { ScriptTarget } from 'typescript-7/ast';
import { API, type TranspileOutput } from 'typescript-7/async';
import {
    FramedJsonRpc,
    resolveTscExecutable,
    type JsonRpcMessage,
} from './framedJsonRpc';
import type { LspStatusState } from './protocol';

export { FramedJsonRpc, resolveTscExecutable, type JsonRpcMessage };

interface PendingRequest {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    method: string;
}

export interface TscBridgeOptions {
    rootUri: string;
    rootDir: string;
    executablePath?: string;
    goMemLimit?: string;
    onStatus?: (state: LspStatusState, message?: string) => void;
    onRecovered?: () => void;
}

const BACKOFF_MS = [100, 500, 2000];
const MAX_CRASHES_PER_MINUTE = 5;

/**
 * Single adapter owning the child `tsc --lsp --stdio` process and its attached
 * `typescript-7/async` `API.fromLSPConnection` session.
 */
export class TscBridge {
    private child: ChildProcess | null = null;
    private rpc: FramedJsonRpc | null = null;
    private apiSession: API<true> | null = null;
    private nextId = 1;
    private pending = new Map<number, PendingRequest>();
    private overlays = new Map<string, { version: number; text: string }>();
    private startPromise: Promise<void> | null = null;
    private disposed = false;
    private crashTimestamps: number[] = [];
    private restartTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly options: TscBridgeOptions) {}

    async start(): Promise<void> {
        if (this.startPromise) {
            return this.startPromise;
        }
        this.startPromise = this.spawnAndInitialize();
        return this.startPromise;
    }

    private async spawnAndInitialize(): Promise<void> {
        if (this.disposed) {
            return;
        }
        this.options.onStatus?.('starting');

        const executable =
            this.options.executablePath ?? resolveTscExecutable();

        const { ELECTRON_RUN_AS_NODE: _, ...baseEnv } = process.env;
        const env: NodeJS.ProcessEnv = {
            ...baseEnv,
            GOMEMLIMIT: this.options.goMemLimit ?? '512MiB',
        };
        // macOS/BSD Unix domain sockets cap `sun_path` at 104 bytes; ensure
        // `tsc`'s `tsgo-api-*/socket` stays well under the limit.
        if (
            process.platform !== 'win32' &&
            env.TMPDIR &&
            env.TMPDIR.length > 60
        ) {
            env.TMPDIR = '/tmp';
        }

        const child = spawn(
            executable,
            ['--lsp', '--stdio', '--clientProcessId', String(process.pid)],
            {
                cwd: this.options.rootDir,
                env,
                stdio: ['pipe', 'pipe', 'pipe'],
            },
        );
        this.child = child;

        if (child.pid !== undefined) {
            try {
                os.setPriority(
                    child.pid,
                    os.constants.priority.PRIORITY_BELOW_NORMAL,
                );
            } catch {
                // Non-fatal if OS disallows priority change.
            }
        }

        const rpc = new FramedJsonRpc(child.stdout, child.stdin);
        this.rpc = rpc;
        rpc.onMessage((msg) => this.handleIncoming(msg));
        child.stderr?.on('data', () => {});

        child.on('exit', (code, signal) => {
            if (this.child === child) {
                this.handleChildExit(code, signal);
            }
        });
        child.on('error', (err) => {
            if (this.child === child) {
                this.options.onStatus?.('error', err.message);
            }
        });

        await this.rawRequest('initialize', {
            capabilities: {
                general: { positionEncodings: ['utf-16'] },
                textDocument: {
                    codeAction: { dynamicRegistration: false },
                    completion: {
                        completionItem: {
                            documentationFormat: ['markdown', 'plaintext'],
                            labelDetailsSupport: true,
                            resolveSupport: {
                                properties: ['documentation', 'detail'],
                            },
                            snippetSupport: false,
                        },
                    },
                    definition: { linkSupport: true },
                    diagnostic: { dynamicRegistration: false },
                    documentHighlight: { dynamicRegistration: false },
                    documentSymbol: {
                        hierarchicalDocumentSymbolSupport: true,
                    },
                    hover: { contentFormat: ['markdown', 'plaintext'] },
                    references: { dynamicRegistration: false },
                    rename: { prepareSupport: true },
                    signatureHelp: {
                        signatureInformation: {
                            documentationFormat: ['markdown', 'plaintext'],
                            parameterInformation: { labelOffsetSupport: true },
                        },
                    },
                },
                workspace: {
                    didChangeWatchedFiles: { dynamicRegistration: true },
                },
            },
            initializationOptions: {
                disablePushDiagnostics: true,
                runExternalCode: false,
            },
            processId: process.pid,
            rootUri: this.options.rootUri,
            workspaceFolders: [
                { name: 'shoreline-session', uri: this.options.rootUri },
            ],
        });

        this.rawNotify('initialized', {});

        const sessionReply = (await this.rawRequest(
            'custom/initializeAPISession',
            {},
        )) as { pipe?: string } | null;

        if (sessionReply?.pipe) {
            this.apiSession = await API.fromLSPConnection({
                pipe: sessionReply.pipe,
            });
        }

        for (const [uri, overlay] of this.overlays) {
            this.rawNotify('textDocument/didOpen', {
                textDocument: {
                    languageId: 'typescript',
                    text: overlay.text,
                    uri,
                    version: overlay.version,
                },
            });
        }

        this.options.onStatus?.('ready');
    }

    private handleIncoming(msg: JsonRpcMessage): void {
        if (msg.id !== undefined && msg.id !== null && !msg.method) {
            const id = Number(msg.id);
            const entry = this.pending.get(id);
            if (!entry) {
                return;
            }
            this.pending.delete(id);
            if (msg.error) {
                const err = new Error(msg.error.message) as Error & {
                    code?: number;
                };
                err.code = msg.error.code;
                entry.reject(err);
            } else {
                entry.resolve(msg.result);
            }
            return;
        }
        if (msg.id !== undefined && msg.id !== null && msg.method) {
            this.rpc?.send({ id: msg.id, jsonrpc: '2.0', result: null });
        }
    }

    private handleChildExit(
        code: number | null,
        signal: NodeJS.Signals | null,
    ): void {
        this.child = null;
        this.rpc = null;
        this.startPromise = null;

        const api = this.apiSession;
        this.apiSession = null;
        if (api) {
            void api.close().catch(() => {});
        }

        const err = new Error(
            `tsc exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
        ) as Error & { code?: number };
        err.code = -32801;
        for (const entry of this.pending.values()) {
            entry.reject(err);
        }
        this.pending.clear();

        if (this.disposed) {
            return;
        }

        const now = Date.now();
        this.crashTimestamps = this.crashTimestamps.filter(
            (ts) => now - ts < 60_000,
        );
        this.crashTimestamps.push(now);

        if (this.crashTimestamps.length > MAX_CRASHES_PER_MINUTE) {
            this.options.onStatus?.(
                'paused',
                'Type checker restarted too many times',
            );
            return;
        }

        this.options.onStatus?.('restarting', 'Type checker restarting...');
        const delay =
            BACKOFF_MS[
                Math.min(this.crashTimestamps.length - 1, BACKOFF_MS.length - 1)
            ];
        this.restartTimer = setTimeout(() => {
            this.restartTimer = null;
            void this.start()
                .then(() => {
                    this.options.onRecovered?.();
                })
                .catch(() => {});
        }, delay);
    }

    private rawRequest(method: string, params: unknown): Promise<unknown> {
        if (!this.rpc) {
            return Promise.reject(new Error('tsc bridge not connected'));
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { method, reject, resolve });
            this.rpc!.send({ id, jsonrpc: '2.0', method, params });
        });
    }

    private rawNotify(method: string, params: unknown): void {
        this.rpc?.send({ jsonrpc: '2.0', method, params });
    }

    async request<T = unknown>(
        method: string,
        params: unknown,
        signal?: AbortSignal,
    ): Promise<T> {
        await this.start();
        if (signal?.aborted) {
            const err = new Error('Request cancelled') as Error & {
                code?: number;
            };
            err.code = -32800;
            throw err;
        }
        if (!this.rpc) {
            throw new Error('tsc bridge unavailable');
        }
        const id = this.nextId++;
        return new Promise<T>((resolve, reject) => {
            const onAbort = () => {
                if (this.pending.has(id)) {
                    this.rawNotify('$/cancelRequest', { id });
                }
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            this.pending.set(id, {
                method,
                reject: (err) => {
                    signal?.removeEventListener('abort', onAbort);
                    reject(err);
                },
                resolve: (value) => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve(value as T);
                },
            });
            this.rpc!.send({ id, jsonrpc: '2.0', method, params });
        });
    }

    async notify(method: string, params: unknown): Promise<void> {
        await this.start();
        this.rawNotify(method, params);
    }

    async syncOverlay(
        uri: string,
        version: number,
        text: string,
    ): Promise<void> {
        const had = this.overlays.has(uri);
        this.overlays.set(uri, { text, version });
        await this.start();
        if (!had) {
            this.rawNotify('textDocument/didOpen', {
                textDocument: { languageId: 'typescript', text, uri, version },
            });
        } else {
            this.rawNotify('textDocument/didChange', {
                contentChanges: [{ text }],
                textDocument: { uri, version },
            });
        }
    }

    async closeOverlay(uri: string): Promise<void> {
        if (!this.overlays.delete(uri)) {
            return;
        }
        if (this.rpc) {
            this.rawNotify('textDocument/didClose', { textDocument: { uri } });
        }
    }

    async notifyFileChanged(uri: string): Promise<void> {
        await this.start();
        this.rawNotify('workspace/didChangeWatchedFiles', {
            changes: [{ type: 2, uri }],
        });
    }

    async getApi(): Promise<API<true> | null> {
        await this.start();
        return this.apiSession;
    }

    async transpileModule(
        code: string,
        fileName = 'patch.ts',
    ): Promise<TranspileOutput> {
        const api = await this.getApi();
        if (!api) {
            throw new Error('TypeScript API session unavailable');
        }
        return api.transpileModule(code, {
            compilerOptions: {
                erasableSyntaxOnly: true,
                sourceMap: true,
                target: ScriptTarget.ESNext,
            },
            fileName,
            reportDiagnostics: true,
        });
    }

    get pid(): number | undefined {
        return this.child?.pid;
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
        const api = this.apiSession;
        this.apiSession = null;
        if (api) {
            await Promise.race([
                api.close().catch(() => {}),
                new Promise((r) => setTimeout(r, 500)),
            ]);
        }
        const child = this.child;
        this.child = null;
        if (child && this.rpc) {
            try {
                await Promise.race([
                    this.rawRequest('shutdown', null),
                    new Promise((r) => setTimeout(r, 1000)),
                ]);
                this.rawNotify('exit', null);
            } catch {
                // Force kill below.
            }
        }
        this.rpc = null;
        if (child && !child.killed) {
            child.kill();
        }
    }
}
