/**
 * Main-process supervisor for the `shoreline-lsp` Electron `utilityProcess`.
 *
 * Manages lifecycle, pushes declarations (`shoreline.d.ts` + `docs-index.json`
 * + schemas), settings, MIDI devices, and workspace assets over `parentPort`,
 * brokers direct Renderer↔LSP `MessageChannelMain` handoffs (so JSON-RPC never
 * crosses Main), and exposes `compileForRuntime` for `DSL_EXECUTE`.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    MessageChannelMain,
    utilityProcess,
    type UtilityProcess,
    type WebContents,
} from 'electron';
import type { ModuleSchema } from '@modular/core';
import {
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    type PrettierConfig,
} from '../../shared/ipcTypes';
import { buildDocsIndex, type DocsIndex } from '../../shared/dsl/docsIndex';
import { toLspPrettierSettings } from '../../shared/dsl/prettierOptions';
import type {
    CompileForRuntimeResponse,
    LspStatusState,
    LspToMainMessage,
    MainToLspMessage,
    ShorelineLspSettings,
    WorkspaceAssetEntry,
} from '../../lsp/protocol';

const BACKOFF_MS = [100, 500, 2000];
const CRASH_WINDOW_MS = 60_000;
const COMPILE_TIMEOUT_MS = 3000;

function resolveLspEntryPath(): string {
    const candidates = [
        path.join(__dirname, 'shoreline-lsp.cjs'),
        path.join(__dirname, 'shoreline-lsp.js'),
        path.join(__dirname, 'entry.cjs'),
        path.join(__dirname, 'entry.js'),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return candidates[0];
}

export interface LspSupervisorOptions {
    getDeclarations: () => {
        libSource: string;
        schemas: readonly ModuleSchema[];
    };
    onStatus?: (state: LspStatusState, message?: string) => void;
}

export class LspSupervisor {
    private child: UtilityProcess | null = null;
    private ready = false;
    private shuttingDown = false;
    private crashTimestamps: number[] = [];
    private restartTimer: ReturnType<typeof setTimeout> | null = null;

    private cachedDocsIndex: { libSource: string; index: DocsIndex } | null =
        null;
    private settings: ShorelineLspSettings | null = null;
    private midiDevices: readonly string[] | null = null;
    private assets: readonly WorkspaceAssetEntry[] | null = null;
    private connectedSender: WebContents | null = null;

    private readonly pendingCompiles = new Map<
        string,
        {
            resolve: (res: CompileForRuntimeResponse | null) => void;
            timer: ReturnType<typeof setTimeout>;
        }
    >();

    constructor(private readonly options: LspSupervisorOptions) {}

    /** Ensures `shoreline-lsp` is running. */
    ensureStarted(): void {
        if (this.child || this.shuttingDown) {
            return;
        }
        const entryPath = resolveLspEntryPath();
        if (!fs.existsSync(entryPath)) {
            this.options.onStatus?.(
                'error',
                `shoreline-lsp bundle missing at ${entryPath}`,
            );
            return;
        }
        this.ready = false;
        this.options.onStatus?.('starting');
        const child = utilityProcess.fork(entryPath, [], {
            serviceName: 'shoreline-lsp',
            stdio: 'pipe',
        });
        this.child = child;

        child.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8').trim();
            if (text) {
                console.error('[shoreline-lsp]', text);
            }
        });

        child.on('message', (raw: unknown) => {
            this.handleMessage(raw as LspToMainMessage);
        });

        child.on('exit', (code) => {
            if (this.child !== child) {
                return;
            }
            this.child = null;
            this.ready = false;
            this.failPendingCompiles();
            if (this.shuttingDown) {
                return;
            }
            console.warn(`[shoreline-lsp] exited unexpectedly (code=${code})`);
            this.scheduleRestart();
        });
    }

    /** Connects a renderer window directly to `shoreline-lsp` via MessagePort. */
    connectClient(sender: WebContents, requestId: string): void {
        this.connectedSender = sender;
        this.ensureStarted();
        if (!this.child) {
            return;
        }
        const { port1, port2 } = new MessageChannelMain();
        this.child.postMessage(
            {
                clientId: requestId,
                type: 'portHandoff',
            } satisfies MainToLspMessage,
            [port2],
        );
        sender.postMessage(LANGUAGE_SERVER_CONNECT_CHANNEL, { id: requestId }, [
            port1,
        ]);
    }

    updateSettings(config: PrettierConfig): void {
        this.settings = toLspPrettierSettings(config);
        this.post({ settings: this.settings, type: 'settingsUpdated' });
    }

    updateMidiDevices(devices: readonly string[]): void {
        this.midiDevices = devices;
        this.post({ devices, type: 'midiDevicesChanged' });
    }

    updateAssets(assets: readonly WorkspaceAssetEntry[]): void {
        this.assets = assets;
        this.post({ assets, type: 'assetsChanged' });
    }

    /** Compiles a patch via `shoreline-lsp` (`api.transpileModule`), or null if unavailable. */
    compileForRuntime(
        source: string,
        uri?: string,
        version?: number,
    ): Promise<CompileForRuntimeResponse | null> {
        if (!this.child || !this.ready) {
            return Promise.resolve(null);
        }
        const requestId = crypto.randomUUID();
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.pendingCompiles.delete(requestId);
                resolve(null);
            }, COMPILE_TIMEOUT_MS);
            this.pendingCompiles.set(requestId, { resolve, timer });
            this.post({
                requestId,
                source,
                type: 'compileForRuntime',
                uri,
                version,
            });
        });
    }

    shutdown(): void {
        this.shuttingDown = true;
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
        this.failPendingCompiles();
        if (this.child) {
            try {
                this.child.postMessage({
                    type: 'shutdown',
                } satisfies MainToLspMessage);
            } catch {
                // Ignore if already closed.
            }
            const target = this.child;
            this.child = null;
            setTimeout(() => {
                try {
                    target.kill();
                } catch {
                    // Already exited.
                }
            }, 500);
        }
    }

    private post(msg: MainToLspMessage): void {
        if (!this.child) {
            return;
        }
        try {
            this.child.postMessage(msg);
        } catch {
            // Child closed; exit listener handles restart.
        }
    }

    private handleMessage(msg: LspToMainMessage): void {
        if (msg.type === 'ready') {
            this.ready = true;
            this.pushAllState();
            this.options.onStatus?.('ready');
            return;
        }
        if (msg.type === 'status') {
            this.options.onStatus?.(msg.state, msg.message);
            return;
        }
        if (msg.type === 'compileForRuntimeResult') {
            const pending = this.pendingCompiles.get(msg.requestId);
            if (pending) {
                clearTimeout(pending.timer);
                this.pendingCompiles.delete(msg.requestId);
                pending.resolve(msg);
            }
        }
    }

    private pushAllState(): void {
        const { libSource, schemas } = this.options.getDeclarations();
        if (
            !this.cachedDocsIndex ||
            this.cachedDocsIndex.libSource !== libSource
        ) {
            this.cachedDocsIndex = {
                index: buildDocsIndex(libSource, schemas),
                libSource,
            };
        }
        this.post({
            docsIndex: this.cachedDocsIndex.index,
            libSource,
            schemas,
            type: 'declarationsUpdated',
        });
        if (this.settings) {
            this.post({ settings: this.settings, type: 'settingsUpdated' });
        }
        if (this.midiDevices) {
            this.post({
                devices: this.midiDevices,
                type: 'midiDevicesChanged',
            });
        }
        if (this.assets) {
            this.post({ assets: this.assets, type: 'assetsChanged' });
        }
    }

    private scheduleRestart(): void {
        const now = Date.now();
        this.crashTimestamps = this.crashTimestamps.filter(
            (t) => now - t < CRASH_WINDOW_MS,
        );
        this.crashTimestamps.push(now);
        if (this.crashTimestamps.length > BACKOFF_MS.length) {
            this.options.onStatus?.(
                'paused',
                'Language server crashed repeatedly; restart Shoreline to recover.',
            );
            return;
        }
        const delay = BACKOFF_MS[this.crashTimestamps.length - 1];
        this.options.onStatus?.('restarting');
        this.restartTimer = setTimeout(() => {
            this.restartTimer = null;
            this.ensureStarted();
            if (
                this.child &&
                this.connectedSender &&
                !this.connectedSender.isDestroyed()
            ) {
                this.connectClient(this.connectedSender, 'reconnect');
            }
        }, delay);
    }

    private failPendingCompiles(): void {
        for (const pending of this.pendingCompiles.values()) {
            clearTimeout(pending.timer);
            pending.resolve(null);
        }
        this.pendingCompiles.clear();
    }
}
