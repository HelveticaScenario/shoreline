/**
 * Main-process supervisor for the `shoreline-lsp` Electron `utilityProcess`.
 *
 * Starts it, restarts it after a crash or a hang, and connects the renderer to
 * it over a `MessageChannelMain`, so JSON-RPC never crosses Main. It remembers
 * the latest state it told a server, and tells it to every new one.
 */
import { isDeepStrictEqual } from 'node:util';
import { MessageChannelMain, type WebContents } from 'electron';
import {
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    type PrettierConfig,
} from '../../shared/ipcTypes';
import type { TranspileResult } from '@shoreline/lang';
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
    SongContext,
    WorkspaceAssetEntry,
} from '../../lsp/protocol';
import { UtilityChild } from '../utilityChild';
import { CompileRequests } from './compileRequests';
import { deleteSessionDir, killProcess } from './orphans';

/** The id of a port the renderer did not ask for, sent after a restart. */
const RECONNECT_ID = 'reconnect';

type Declarations = Omit<
    Extract<MainToLspMessage, { type: 'declarationsUpdated' }>,
    'type'
>;

const runRecordsKey = (uri: string) => `runRecords ${uri}`;
const songContextKey = (songUri: string) => `songContext ${songUri}`;

const RESTART_WAITS_MS = [100, 500, 2000];

export interface LspSupervisorOptions {
    /** Builds the declarations, which hold for the whole launch. */
    getDeclarations: () => Declarations;
    onStatus?: (status: LanguageStatus) => void;
}

export class LspSupervisor {
    private readonly child = new UtilityChild<
        MainToLspMessage,
        LspToMainMessage
    >({
        entryFile: 'shoreline-lsp.mjs',
        hooks: {
            exited: () => this.handleExit(),
            failed: (hung) =>
                this.setServer(
                    'failed',
                    `The language server keeps ${hung ? 'freezing' : 'crashing'}.`,
                ),
            message: (msg) => this.handleMessage(msg),
            restartDue: () => {
                this.ensureStarted();
                this.handOffPort();
            },
            restarting: () => this.setServer('restarting'),
        },
        ping: (id) => ({ id, type: 'ping' }),
        restartWaitsMs: RESTART_WAITS_MS,
        serviceName: 'shoreline-lsp',
    });
    private sessionDir: string | null = null;
    private tscPid: number | null = null;

    private server: LanguageStatus['server'] = 'starting';
    private serverMessage: string | undefined;
    private typeChecker: TypeCheckerState = 'starting';
    private typeCheckerMessage: string | undefined;
    private declarations: LanguageStatus['declarations'];
    private lastStatus: LanguageStatus | null = null;

    /** The last message of each kind of state, which every new server gets. */
    private readonly remembered = new Map<string, MainToLspMessage>();

    private client: {
        sender: WebContents;
        /** A connect request that has no port yet. */
        unansweredId: string | null;
    } | null = null;

    private readonly compiles = new CompileRequests((req) => this.post(req));

    constructor(private readonly options: LspSupervisorOptions) {}

    get status(): LanguageStatus {
        return {
            declarations: this.declarations,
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

    updateSongContext(context: SongContext): void {
        this.remember(songContextKey(context.songUri), {
            context,
            type: 'songContextUpdated',
        });
    }

    /** Stops sending what the cues of a song script no window shows can name. */
    forgetSongContext(songUri: string): void {
        this.remembered.delete(songContextKey(songUri));
    }

    /** Stops sending the records of a patch whose editor model is gone. */
    forgetRunRecords(uri: string): void {
        this.remembered.delete(runRecordsKey(uri));
    }

    /**
     * Compiles a patch or a song script in the language server, waiting for
     * one that starts or restarts. It is unavailable at once when the server
     * has failed.
     */
    compileForRuntime(
        req: Pick<CompileForRuntimeRequest, 'kind' | 'source' | 'uri'>,
        signal?: AbortSignal,
    ): Promise<TranspileResult> {
        if (this.server === 'starting') {
            this.ensureStarted();
        }
        return this.compiles.request(req, signal);
    }

    /** Starts whatever has stopped: the server, or its type checker. */
    retry(): void {
        if (this.child.running) {
            this.post({ type: 'retryTypeChecker' });
            return;
        }
        this.child.resetRestarts();
        this.ensureStarted();
        this.handOffPort();
    }

    shutdown(): void {
        this.compiles.serverFailed('Shoreline is quitting.');
        if (this.child.shutdown({ type: 'shutdown' })) {
            this.killTsc();
            deleteSessionDir(this.sessionDir);
        }
    }

    private ensureStarted(): void {
        // A restart lasts through the new server's start.
        const server = this.server;
        switch (this.child.start()) {
            case 'missing':
                this.setServer(
                    'failed',
                    `The language server is missing from this build (${this.child.entryPath}).`,
                );
                return;
            case 'started':
                this.sessionDir = null;
                this.tscPid = null;
                if (server !== 'restarting') {
                    this.setServer('starting');
                }
                return;
        }
    }

    private handleMessage(msg: LspToMainMessage): void {
        switch (msg.type) {
            case 'ready':
                this.sessionDir = msg.sessionDir;
                this.refreshDeclarations();
                this.remembered.forEach((message) => this.post(message));
                this.setServer('ready');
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
        this.compiles.serverLost();
        this.killTsc();
        this.typeChecker = 'starting';
        this.typeCheckerMessage = undefined;
    }

    /** Kills a dead server's type checker, which runs on until it notices. */
    private killTsc(): void {
        if (this.tscPid !== null) {
            killProcess(this.tscPid);
        }
    }

    /** Gives the renderer and the server the two ends of a fresh channel. */
    private handOffPort(): void {
        if (
            !this.child.running ||
            !this.client ||
            this.client.sender.isDestroyed()
        ) {
            return;
        }
        const { sender, unansweredId } = this.client;
        const id = unansweredId ?? RECONNECT_ID;
        this.client.unansweredId = null;
        const { port1, port2 } = new MessageChannelMain();
        this.child.post({ clientId: id, type: 'portHandoff' }, [port2]);
        sender.postMessage(LANGUAGE_SERVER_CONNECT_CHANNEL, { id }, [port1]);
    }

    private post(msg: MainToLspMessage): void {
        this.child.post(msg);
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
            this.declarations = undefined;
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
            this.declarations = kept ? 'stale' : 'missing';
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
