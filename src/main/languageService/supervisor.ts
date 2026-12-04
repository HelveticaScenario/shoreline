/**
 * Main-process supervisor for the `shoreline-lsp` Electron `utilityProcess`.
 *
 * Starts it, restarts it after a crash or a hang, and connects the renderer to
 * it over a `MessageChannelMain`, so JSON-RPC never crosses Main. It remembers
 * the latest state it told a server, and tells it to every new one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
    MessageChannelMain,
    utilityProcess,
    type UtilityProcess,
    type WebContents,
} from 'electron';
import {
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    type PrettierConfig,
} from '../../shared/ipcTypes';
import type { CompileResult } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type {
    LanguageStatus,
    TypeCheckerState,
} from '../../shared/languageTooling';
import type {
    CompileForRuntimeRequest,
    LspToMainMessage,
    MainToLspMessage,
    RunRecords,
    WorkspaceAssetEntry,
} from '../../lsp/protocol';
import { CompileRequests } from './compileRequests';
import { LivenessPing } from './livenessPing';
import { deleteSessionDir, killProcess } from './orphans';
import { RestartLimit } from '../../shared/restartLimit';

/** How long a server asked to shut down gets before it is killed. */
const SHUTDOWN_GRACE_MS = 500;

/** The id of a port the renderer did not ask for, sent after a restart. */
const RECONNECT_ID = 'reconnect';

type Declarations = Omit<
    Extract<MainToLspMessage, { type: 'declarationsUpdated' }>,
    'type'
>;

const runRecordsKey = (uri: string) => `runRecords ${uri}`;

const RESTART_WAITS_MS = [100, 500, 2000];

export interface LspSupervisorOptions {
    /** Builds the declarations, which hold for the whole launch. */
    getDeclarations: () => Declarations;
    onStatus?: (status: LanguageStatus) => void;
}

export class LspSupervisor {
    private child: UtilityProcess | null = null;
    private shuttingDown = false;
    private readonly restarts = new RestartLimit(RESTART_WAITS_MS);
    private hung = false;
    private restartTimer: ReturnType<typeof setTimeout> | null = null;
    private sessionDir: string | null = null;
    private tscPid: number | null = null;

    private server: LanguageStatus['server'] = 'starting';
    private serverMessage: string | undefined;
    private typeChecker: TypeCheckerState = 'starting';
    private typeCheckerMessage: string | undefined;
    private declarationsWarning: string | undefined;
    private lastStatus: LanguageStatus | null = null;

    /** The last message of each kind of state, which every new server gets. */
    private readonly remembered = new Map<string, MainToLspMessage>();

    private client: {
        sender: WebContents;
        /** A connect request that has no port yet. */
        unansweredId: string | null;
    } | null = null;

    private readonly compiles = new CompileRequests((req) => this.post(req));
    private readonly liveness = new LivenessPing(
        (id) => this.post({ id, type: 'ping' }),
        () => this.killStuckServer(),
    );

    constructor(private readonly options: LspSupervisorOptions) {}

    get status(): LanguageStatus {
        return {
            declarationsWarning: this.declarationsWarning,
            message: this.serverMessage ?? this.typeCheckerMessage,
            server: this.server,
            typeChecker: this.typeChecker,
        };
    }

    /**
     * Connects a renderer window to `shoreline-lsp`, starting it if needed. A
     * server that has failed answers once it starts again.
     */
    connectClient(sender: WebContents, requestId: string): void {
        if (this.client) {
            // The new client's document versions start again from 1.
            for (const [key, { type }] of this.remembered) {
                if (type === 'runResultsUpdated') {
                    this.remembered.delete(key);
                }
            }
        }
        this.client = { sender, unansweredId: requestId };
        if (this.server !== 'failed') {
            this.ensureStarted();
        }
        this.handOffPort();
    }

    updateSettings(config: PrettierConfig): void {
        this.remember('settings', {
            settings: resolvePrettierOptions(config),
            type: 'settingsUpdated',
        });
    }

    updateMidiInputs(inputs: string[]): void {
        this.remember('midi', { inputs, type: 'midiInputsChanged' });
    }

    updateAssets(assets: readonly WorkspaceAssetEntry[]): void {
        this.remember('assets', { assets, type: 'assetsChanged' });
    }

    updateRunRecords(records: RunRecords): void {
        // Equal records are sent again: the server drops a run's records when
        // its patch closes, and versions start over when it opens.
        const message = { records, type: 'runResultsUpdated' } as const;
        this.remembered.set(runRecordsKey(records.uri), message);
        this.post(message);
    }

    /** Stops sending the records of a patch whose editor model is gone. */
    forgetRunRecords(uri: string): void {
        this.remembered.delete(runRecordsKey(uri));
    }

    /**
     * Compiles a patch in the language server, waiting for one that starts or
     * restarts. It is unavailable at once when the server has failed.
     */
    compileForRuntime(
        req: Pick<CompileForRuntimeRequest, 'source' | 'uri'>,
        signal?: AbortSignal,
    ): Promise<CompileResult> {
        if (this.server === 'starting') {
            this.ensureStarted();
        }
        return this.compiles.request(req, signal);
    }

    /** Starts whatever has stopped: the server, or its type checker. */
    retry(): void {
        if (this.child) {
            this.post({ type: 'retryTypeChecker' });
            return;
        }
        this.restarts.reset();
        this.ensureStarted();
        this.handOffPort();
    }

    shutdown(): void {
        this.shuttingDown = true;
        this.cancelRestart();
        this.liveness.stop();
        this.compiles.serverFailed('Shoreline is quitting.');
        const child = this.child;
        if (!child) {
            return;
        }
        this.post({ type: 'shutdown' });
        this.child = null;
        this.killTsc();
        deleteSessionDir(this.sessionDir);
        setTimeout(() => child.kill(), SHUTDOWN_GRACE_MS);
    }

    private ensureStarted(): void {
        if (this.child || this.shuttingDown) {
            return;
        }
        this.cancelRestart();
        const entryPath = path.join(__dirname, 'shoreline-lsp.mjs');
        if (!fs.existsSync(entryPath)) {
            this.setServer(
                'failed',
                `The language server is missing from this build (${entryPath}).`,
            );
            return;
        }
        // A restart lasts through the new server's start.
        if (this.server !== 'restarting') {
            this.setServer('starting');
        }
        const child = utilityProcess.fork(entryPath, [], {
            serviceName: 'shoreline-lsp',
            stdio: 'pipe',
        });
        this.child = child;
        this.hung = false;
        this.sessionDir = null;
        this.tscPid = null;
        this.liveness.start();

        // Unread output fills its pipe, which would block the server.
        for (const stream of [child.stdout, child.stderr]) {
            stream?.on('data', (chunk: Buffer) => {
                const text = chunk.toString('utf8').trim();
                if (text) {
                    console.error('[shoreline-lsp]', text);
                }
            });
        }
        child.on('message', (raw: unknown) => {
            if (this.child === child) {
                this.handleMessage(raw as LspToMainMessage);
            }
        });
        // Without a listener, a fatal error in the server throws in Main. The
        // report is left out because it lists the environment variables.
        child.on('error', (type, location) => {
            console.error(`[shoreline-lsp] ${type} in ${location}`);
        });
        child.on('exit', (code) => {
            if (this.child === child) {
                console.warn(`[shoreline-lsp] exited (code ${code})`);
                this.handleExit();
            }
        });
    }

    private handleMessage(msg: LspToMainMessage): void {
        switch (msg.type) {
            case 'ready':
                this.sessionDir = msg.sessionDir;
                this.refreshDeclarations();
                this.remembered.forEach((message) => this.post(message));
                this.setServer('ready');
                return;
            case 'pong':
                this.liveness.answer(msg.id);
                return;
            case 'typeChecker':
                this.tscPid = msg.pid;
                this.typeChecker = msg.state;
                this.typeCheckerMessage = msg.message;
                this.publishStatus();
                return;
            case 'compileForRuntimeResult':
                this.compiles.answer(msg.requestId, msg.result);
                return;
        }
    }

    private handleExit(): void {
        this.child = null;
        this.liveness.stop();
        this.compiles.serverLost();
        this.killTsc();
        this.typeChecker = 'starting';
        this.typeCheckerMessage = undefined;
        this.scheduleRestart();
    }

    /** Kills a dead server's type checker, which runs on until it notices. */
    private killTsc(): void {
        if (this.tscPid !== null) {
            killProcess(this.tscPid);
        }
    }

    private killStuckServer(): void {
        console.warn('[shoreline-lsp] stopped answering; restarting it');
        this.hung = true;
        const pid = this.child?.pid;
        if (pid === undefined) {
            this.child?.kill();
        } else {
            killProcess(pid);
        }
    }

    private scheduleRestart(): void {
        const delay = this.restarts.delayAfter(this.hung ? 'hang' : 'crash');
        if (delay === null) {
            this.setServer(
                'failed',
                `The language server keeps ${this.hung ? 'freezing' : 'crashing'}.`,
            );
            return;
        }
        this.setServer('restarting');
        this.restartTimer = setTimeout(() => {
            this.ensureStarted();
            this.handOffPort();
        }, delay);
    }

    private cancelRestart(): void {
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
    }

    /** Gives the renderer and the server the two ends of a fresh channel. */
    private handOffPort(): void {
        if (!this.child || !this.client || this.client.sender.isDestroyed()) {
            return;
        }
        const { sender, unansweredId } = this.client;
        const id = unansweredId ?? RECONNECT_ID;
        this.client.unansweredId = null;
        const { port1, port2 } = new MessageChannelMain();
        this.child.postMessage(
            { clientId: id, type: 'portHandoff' } satisfies MainToLspMessage,
            [port2],
        );
        sender.postMessage(LANGUAGE_SERVER_CONNECT_CHANNEL, { id }, [port1]);
    }

    private post(msg: MainToLspMessage): void {
        this.child?.postMessage(msg);
    }

    private remember(key: string, message: MainToLspMessage): void {
        if (!isDeepStrictEqual(message, this.remembered.get(key))) {
            this.remembered.set(key, message);
            this.post(message);
        }
    }

    /**
     * Keeps the last declarations that worked when making them fails, and
     * says so in the status. The server's `ready` publishes it.
     */
    private refreshDeclarations(): void {
        try {
            const declarations = this.options.getDeclarations();
            if (!declarations.libSource.trim()) {
                throw new Error('the declarations are empty');
            }
            this.remembered.set('declarations', {
                ...declarations,
                type: 'declarationsUpdated',
            });
            this.declarationsWarning = undefined;
        } catch (error) {
            const kept = this.remembered.has('declarations');
            console.warn(
                `[shoreline-lsp] could not make the DSL declarations; ${
                    kept
                        ? 'keeping the last ones'
                        : 'patches are checked without them'
                }:`,
                error,
            );
            this.declarationsWarning = kept
                ? "The DSL's types could not be rebuilt, so patches are checked against the last ones that worked."
                : "The DSL's types could not be made, so patches are checked without them.";
        }
    }

    private setServer(
        server: LanguageStatus['server'],
        message?: string,
    ): void {
        this.server = server;
        this.serverMessage = message;
        this.publishStatus();
        switch (server) {
            case 'ready':
                this.compiles.serverReady();
                return;
            case 'failed':
                this.compiles.serverFailed(message ?? 'It has failed.');
                return;
            default:
                this.compiles.serverStarting();
        }
    }

    private publishStatus(): void {
        const status = this.status;
        if (isDeepStrictEqual(status, this.lastStatus)) {
            return;
        }
        this.lastStatus = status;
        if (status.message) {
            console.warn('[shoreline-lsp]', status.message);
        }
        this.options.onStatus?.(status);
    }
}
