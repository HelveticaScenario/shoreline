import { LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import type {
    API,
    TranspileOptions,
    TranspileOutput,
} from 'typescript-7/async';
import type { TypeCheckerState } from '../shared/languageTooling';
import { RestartLimit } from '../shared/restartLimit';
import { pendingResult, untilAborted } from './responseError';
import { TscOverlays } from './tscOverlays';
import { resolveTscExecutable } from './tscExecutable';
import { TscProcess, isMissingProgram, type TscEnd } from './tscProcess';
import { TRANSPILE_OPTIONS } from './transpileOptions';

export interface TscBridgeOptions {
    rootUri: string;
    rootDir: string;
    executablePath?: string;
    /** How long tsc has to answer each step of starting. */
    handshakeTimeoutMs?: number;
    /** How long tsc has to compile a patch. */
    compileTimeoutMs?: number;
    /** Runs before each tsc starts, to put back the files it reads. */
    beforeSpawn?: () => void;
    onStatus?: (state: TypeCheckerState, message?: string) => void;
    /** Runs each time answers may be better than those given before. */
    onRecovered?: () => void;
}

const RESTART_WAITS_MS = [100, 500, 2000, 2000, 2000];
const HANDSHAKE_TIMEOUT_MS = 10_000;
const COMPILE_TIMEOUT_MS = 10_000;

/**
 * Keeps one `tsc --lsp --stdio` running, with its API session and the files it
 * has open. While tsc is starting or waiting to restart, requests wait for it;
 * while it is paused or missing they fail at once, until `retry`.
 */
export class TscBridge {
    private state: TypeCheckerState | 'idle' | 'disposed' = 'idle';
    private message: string | undefined;
    private tsc: TscProcess | null = null;
    private starting = pendingResult();
    private readonly overlays = new TscOverlays();
    private readonly restarts = new RestartLimit(RESTART_WAITS_MS);
    private restartTimer: ReturnType<typeof setTimeout> | null = null;
    /** Whether tsc was lost since it was last ready. */
    private recovering = false;

    constructor(private readonly options: TscBridgeOptions) {}

    /** Resolves once tsc answers requests. */
    start(): Promise<void> {
        // A launch that fails at once puts another promise in its place.
        const { promise } = this.starting;
        switch (this.state) {
            case 'idle':
                this.launch('starting');
                return promise;
            case 'starting':
            case 'restarting':
                return promise;
            case 'ready':
                return Promise.resolve();
            default:
                return Promise.reject(this.notReady());
        }
    }

    /** Starts tsc again at once, with a clean crash count, unless it runs. */
    async retry(): Promise<void> {
        switch (this.state) {
            case 'restarting':
                if (!this.tsc) {
                    this.launchAfresh();
                }
                break;
            case 'paused':
            case 'missing':
                this.launchAfresh();
                break;
        }
        return this.start();
    }

    private launchAfresh(): void {
        this.restarts.reset();
        this.launch('restarting');
    }

    private notReady(): ResponseError {
        return new ResponseError(
            LSPErrorCodes.ServerCancelled,
            this.message ?? 'The type checker is not ready',
        );
    }

    private setState(state: TypeCheckerState, message?: string): void {
        this.state = state;
        this.message = message;
        this.options.onStatus?.(state, message);
    }

    private launch(state: 'starting' | 'restarting'): void {
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
        let tsc: TscProcess;
        try {
            this.options.beforeSpawn?.();
            tsc = new TscProcess({
                executable:
                    this.options.executablePath ?? resolveTscExecutable(),
                onApiLate: () => {
                    if (this.tsc === tsc) {
                        this.options.onRecovered?.();
                    }
                },
                onEnd: (end) => {
                    if (this.tsc === tsc) {
                        this.handleEnd(end);
                    }
                },
                rootDir: this.options.rootDir,
                rootUri: this.options.rootUri,
                timeoutMs:
                    this.options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS,
            });
        } catch (err) {
            this.handleEnd({
                message: err instanceof Error ? err.message : String(err),
                missing: isMissingProgram(err),
            });
            return;
        }
        this.tsc = tsc;
        this.setState(state);
        tsc.connect().then(
            () => {
                if (this.tsc === tsc) {
                    this.handleReady(tsc);
                }
            },
            (err: Error) => tsc.kill(err.message),
        );
    }

    private handleReady(tsc: TscProcess): void {
        this.overlays.sendAll((method, params) => tsc.notify(method, params));
        this.setState('ready');
        this.starting.resolve();
        if (this.recovering) {
            this.recovering = false;
            this.options.onRecovered?.();
        }
    }

    private handleEnd({ message, missing }: TscEnd): void {
        this.tsc = null;
        this.overlays.reset();
        this.recovering = true;
        const failed = this.starting;
        this.starting = pendingResult();

        const wait = missing ? null : this.restarts.delayAfter('crash');
        if (wait !== null) {
            this.restartTimer = setTimeout(
                () => this.launch('restarting'),
                wait,
            );
            this.setState('restarting', message);
        } else if (missing) {
            this.setState('missing', message);
        } else {
            this.setState(
                'paused',
                `The type checker stopped too many times: ${message}`,
            );
        }
        failed.reject(this.notReady());
    }

    async request<T = unknown>(
        method: string,
        params: unknown,
        signal?: AbortSignal,
    ): Promise<T> {
        await untilAborted(this.start(), signal);
        if (!this.tsc) {
            throw this.notReady();
        }
        return this.tsc.request<T>(method, params, signal);
    }

    /**
     * Keeps `text` as the open file `uri`. tsc is told at once, or as soon as
     * it is ready.
     */
    syncOverlay(uri: string, version: number, text: string): void {
        this.overlays.set(uri, version, text);
        this.sendOverlay(uri);
    }

    closeOverlay(uri: string): void {
        this.overlays.delete(uri);
        this.sendOverlay(uri);
    }

    private sendOverlay(uri: string): void {
        const { tsc } = this;
        if (this.state === 'ready' && tsc) {
            this.overlays.send(uri, (method, params) =>
                tsc.notify(method, params),
            );
        }
    }

    /** A tsc that is not ready has read no files, so it need not be told. */
    notifyFileChanged(uri: string): void {
        if (this.state === 'ready') {
            this.tsc?.notify('workspace/didChangeWatchedFiles', {
                changes: [{ type: 2, uri }],
            });
        }
    }

    /** The API, or null when it cannot be attached. */
    async getApi(signal?: AbortSignal): Promise<API<true> | null> {
        await untilAborted(this.start(), signal);
        await untilAborted(this.tsc?.apiTried ?? Promise.resolve(), signal);
        return this.tsc?.api ?? null;
    }

    /**
     * The API once it sees the newest text of `uri`: tsc takes in edits when it
     * answers a language request, and API calls alone read the text before.
     */
    async getSyncedApi(
        uri: string,
        signal?: AbortSignal,
    ): Promise<API<true> | null> {
        await this.request(
            'textDocument/documentSymbol',
            { textDocument: { uri } },
            signal,
        );
        return this.getApi(signal);
    }

    /** Whether tsc answers requests now, without waiting for it to start. */
    get isReady(): boolean {
        return this.state === 'ready';
    }

    /** Whether `api` is the session of the running tsc. */
    isCurrentApi(api: API<true>): boolean {
        return this.tsc?.api === api;
    }

    /** A tsc that is ready and its API, after any restarts that takes. */
    private async attachedTsc(): Promise<{ api: API<true>; tsc: TscProcess }> {
        while (true) {
            try {
                await this.start();
                const { tsc } = this;
                if (tsc) {
                    const limit = AbortSignal.timeout(this.compileTimeoutMs);
                    const api = await untilAborted(tsc.apiAttached, limit);
                    return { api, tsc };
                }
            } catch {
                if (this.state === 'ready') {
                    throw new ResponseError(
                        LSPErrorCodes.ServerCancelled,
                        'The type checker cannot be reached.',
                    );
                }
                if (this.state !== 'restarting') {
                    throw this.notReady();
                }
            }
        }
    }

    /**
     * Compiles TypeScript to JavaScript. When tsc stops or is stuck meanwhile,
     * compiles once more on the next tsc.
     */
    async transpileModule(
        code: string,
        options: TranspileOptions = TRANSPILE_OPTIONS,
    ): Promise<TranspileOutput> {
        for (let tries = 1; ; tries++) {
            const { api, tsc } = await this.attachedTsc();
            const limit = setTimeout(
                () => tsc.kill('tsc took too long to compile a patch'),
                this.compileTimeoutMs,
            );
            try {
                return await api.transpileModule(code, options);
            } catch (err) {
                if (this.isCurrentApi(api)) {
                    throw err;
                }
                if (tries === 2) {
                    throw new ResponseError(
                        LSPErrorCodes.ContentModified,
                        'The type checker stopped twice while it compiled this patch.',
                    );
                }
            } finally {
                clearTimeout(limit);
            }
        }
    }

    private get compileTimeoutMs(): number {
        return this.options.compileTimeoutMs ?? COMPILE_TIMEOUT_MS;
    }

    get pid(): number | undefined {
        return this.tsc?.pid;
    }

    async dispose(): Promise<void> {
        this.state = 'disposed';
        this.message = 'The language server is shutting down';
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
        this.starting.reject(this.notReady());
        const { tsc } = this;
        this.tsc = null;
        await tsc?.shutdown();
    }
}
