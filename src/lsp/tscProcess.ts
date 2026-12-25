import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as os from 'node:os';
import { LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import { FramedJsonRpc, type JsonRpcMessage } from './framedJsonRpc';
import { pendingResult, stopped, untilAborted } from './responseError';
import { connectTscApi, type TscApi } from './tscApi';
import { INITIALIZE_PARAMS } from './tscInitialize';

const GO_MEMORY_LIMIT = '512MiB';

/** How long a stopping tsc has before it is killed. */
const SHUTDOWN_GRACE_MS = 200;

/** How long a process whose streams close has to exit by itself. */
const CLOSED_GRACE_MS = 200;

/** The waits between tries to attach an API that never worked. */
const API_RETRY_MS = [100, 500, 2000, 10_000];

/** Spawn failures that pass: the machine is out of something for a moment. */
const TRANSIENT_SPAWN_ERRORS = new Set([
    'EAGAIN',
    'EMFILE',
    'ENFILE',
    'ENOMEM',
]);

export interface TscProcessOptions {
    executable: string;
    rootUri: string;
    rootDir: string;
    /** How long tsc has to answer each step of starting. */
    timeoutMs: number;
    /** Runs when the API is attached after the first try failed. */
    onApiLate: () => void;
    /** Runs once, when the process is gone or is being killed. */
    onEnd: (end: TscEnd) => void;
}

export interface TscEnd {
    message: string;
    /** The program itself cannot be run, so running it again is no use. */
    missing: boolean;
}

/** Whether a failed spawn means the program cannot be run at all. */
export function isMissingProgram(err: unknown): boolean {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === undefined || !TRANSIENT_SPAWN_ERRORS.has(code);
}

/** One running `tsc --lsp --stdio` and the API session attached to it. */
export class TscProcess {
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly rpc: FramedJsonRpc;
    private readonly pending = new Map<number, PromiseWithResolvers<unknown>>();
    private readonly firstApiTry = Promise.withResolvers<void>();
    private tscApi: TscApi | null = null;
    private attached = pendingResult<TscApi['api']>();
    private apiRetry: ReturnType<typeof setTimeout> | undefined;
    private closedLimit: ReturnType<typeof setTimeout> | undefined;
    private nextId = 1;
    private ended = false;

    /** Throws when the operating system refuses to start the program. */
    constructor(private readonly options: TscProcessOptions) {
        const { ELECTRON_RUN_AS_NODE: _, ...baseEnv } = process.env;
        const env: NodeJS.ProcessEnv = {
            ...baseEnv,
            GOMEMLIMIT: GO_MEMORY_LIMIT,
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
            options.executable,
            ['--lsp', '--stdio', '--clientProcessId', String(process.pid)],
            { cwd: options.rootDir, env, stdio: ['pipe', 'pipe', 'pipe'] },
        );
        this.child = child;
        child.on('error', (err) => {
            if (child.pid === undefined) {
                this.end({
                    message: err.message,
                    missing: isMissingProgram(err),
                });
            }
        });
        child.on('exit', (code, signal) => {
            this.end({
                message: `tsc exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
                missing: false,
            });
        });
        if (!child.stdout) {
            // Node makes no streams when the machine has no file handles left.
            throw Object.assign(new Error('Too many files are open'), {
                code: 'EMFILE',
            });
        }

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

        this.rpc = new FramedJsonRpc(child.stdout, child.stdin, {
            onBroken: (err) => this.kill(err.message),
            onMessage: (msg) => this.handleIncoming(msg),
        });
        child.stderr.on('error', () => {});
        child.stderr.resume();
        // Nothing can be asked of a process that closed one of these.
        child.stdin.once('close', () => this.handleClosed());
        child.stdout.once('close', () => this.handleClosed());
    }

    get pid(): number | undefined {
        return this.child.pid;
    }

    /** The attached API session, or null when none could be attached. */
    get api(): TscApi['api'] | null {
        return this.tscApi?.api ?? null;
    }

    /** The API once it is attached. Rejects when the process ends first. */
    get apiAttached(): Promise<TscApi['api']> {
        return this.attached.promise;
    }

    /** Resolves once the API was attached, or could not be at first. */
    get apiTried(): Promise<void> {
        return this.firstApiTry.promise;
    }

    /**
     * Completes the language server handshake, after which requests work. The
     * API is attached after that.
     */
    async connect(): Promise<void> {
        const limit = setTimeout(
            () => this.kill('tsc started but did not answer'),
            this.options.timeoutMs,
        );
        try {
            await this.request('initialize', {
                ...INITIALIZE_PARAMS,
                processId: process.pid,
                rootUri: this.options.rootUri,
                workspaceFolders: [
                    { name: 'shoreline-session', uri: this.options.rootUri },
                ],
            });
        } finally {
            clearTimeout(limit);
        }
        this.notify('initialized', {});
        this.openApi(0);
    }

    /** Tries to attach the API until it works, after `failures` tries. */
    private openApi(failures: number): void {
        this.attachApi().then(
            () => {
                this.firstApiTry.resolve();
                if (failures > 0) {
                    this.options.onApiLate();
                }
            },
            (err: Error) => {
                this.firstApiTry.resolve();
                if (this.ended) {
                    return;
                }
                if (failures === 0) {
                    console.error('TypeScript API:', err.message);
                }
                this.apiRetry = setTimeout(
                    () => this.openApi(failures + 1),
                    API_RETRY_MS[Math.min(failures, API_RETRY_MS.length - 1)],
                );
            },
        );
    }

    private async attachApi(): Promise<void> {
        const { timeoutMs } = this.options;
        const timeout = AbortSignal.timeout(timeoutMs);
        const reply = await this.request<{ pipe?: string } | null>(
            'custom/initializeAPISession',
            {},
            timeout,
        );
        if (!reply?.pipe) {
            throw new Error('tsc opened no API session');
        }
        const tscApi = await connectTscApi(reply.pipe, timeoutMs, () => {
            this.tscApi = null;
            this.attached = pendingResult();
            if (!this.ended) {
                // A session that worked is worth a new process to get back.
                this.attachApi().catch((err: Error) => this.kill(err.message));
            }
        });
        if (this.ended) {
            tscApi.close();
            throw new Error('tsc has exited');
        }
        this.tscApi = tscApi;
        this.attached.resolve(tscApi.api);
    }

    /** Rejects as soon as `signal` aborts, and tells tsc to stop the work. */
    async request<T = unknown>(
        method: string,
        params: unknown,
        signal?: AbortSignal,
    ): Promise<T> {
        if (this.ended) {
            throw new ResponseError(
                LSPErrorCodes.ContentModified,
                'tsc has exited',
            );
        }
        if (signal?.aborted) {
            throw stopped(signal);
        }
        const id = this.nextId++;
        const reply = Promise.withResolvers<any>();
        this.pending.set(id, reply);
        this.rpc.send({ id, jsonrpc: '2.0', method, params });
        try {
            return await untilAborted<T>(reply.promise, signal);
        } finally {
            if (this.pending.delete(id)) {
                this.notify('$/cancelRequest', { id });
            }
        }
    }

    notify(method: string, params: unknown): void {
        this.rpc.send({ jsonrpc: '2.0', method, params });
    }

    private handleIncoming(msg: JsonRpcMessage): void {
        if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
            this.kill('tsc sent something other than a message');
            return;
        }
        if (msg.id === undefined || msg.id === null) {
            return;
        }
        if (msg.method) {
            this.rpc.send({ id: msg.id, jsonrpc: '2.0', result: null });
            return;
        }
        const id = Number(msg.id);
        const entry = this.pending.get(id);
        this.pending.delete(id);
        if (msg.error) {
            entry?.reject(new ResponseError(msg.error.code, msg.error.message));
        } else {
            entry?.resolve(msg.result);
        }
    }

    private handleClosed(): void {
        if (!this.ended) {
            this.closedLimit ??= setTimeout(
                () => this.kill('tsc closed its connection'),
                CLOSED_GRACE_MS,
            );
        }
    }

    /** Ends the process at once. */
    kill(message: string): void {
        this.child.kill('SIGKILL');
        this.end({ message, missing: false });
    }

    /**
     * Lets tsc close by itself for a moment, then kills it. Resolves once the
     * process is gone, as Windows keeps the folder it runs in until then.
     */
    async shutdown(): Promise<void> {
        const exited = this.exited();
        if (!this.ended) {
            this.tscApi?.close();
            const closing = this.request('shutdown', null).then(() => {
                this.notify('exit', null);
                return exited;
            });
            const grace = AbortSignal.timeout(SHUTDOWN_GRACE_MS);
            await untilAborted(closing, grace).catch(() => {});
            this.kill('tsc was shut down');
        }
        await exited;
    }

    /** Resolves once the process has exited, or at once when it never ran. */
    private exited(): Promise<void> {
        const { child } = this;
        if (
            child.pid === undefined ||
            child.exitCode !== null ||
            child.signalCode !== null
        ) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            child.once('exit', () => resolve());
        });
    }

    private end(end: TscEnd): void {
        if (this.ended) {
            return;
        }
        this.ended = true;
        clearTimeout(this.apiRetry);
        clearTimeout(this.closedLimit);
        const tscApi = this.tscApi;
        this.tscApi = null;
        // Told first, so that calls rejected below already find no process.
        this.options.onEnd(end);
        const err = new ResponseError(
            LSPErrorCodes.ContentModified,
            end.message,
        );
        for (const [id, entry] of this.pending) {
            this.pending.delete(id);
            entry.reject(err);
        }
        this.firstApiTry.resolve();
        this.attached.reject(err);
        tscApi?.close();
    }
}
