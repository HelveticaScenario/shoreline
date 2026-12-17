import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionClockState,
    SessionPeer,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionStatus,
} from '../../shared/sessionTypes';
import { GuestAssetCache, type AssetBlobWriter } from './assetStore';
import { ClockSyncFilter, toLocalClockConfig } from './clockSync';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    attachSessionChannels,
    type AssetChunkMessage,
    type ControlMessage,
    type SessionChannels,
} from './protocol';
import { normalizeRoomCode, topicFromRoomCode } from './roomCode';
import type { SessionHostBridge } from './sessionTypesInternal';
import { WorkspaceDocStore } from './workspaceDoc';

const RPC_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 25_000;
const ASSET_INACTIVITY_TIMEOUT_MS = 20_000;
const CLOCK_PING_INTERVAL_MS = 2_500;

interface PendingRpc {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

interface PendingAssetDownload {
    writer: AssetBlobWriter;
    writeQueue: Promise<void>;
    failed: boolean;
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    resetTimer: () => void;
}

function defaultClock(): SessionClockState {
    return {
        denominator: 4,
        numerator: 4,
        originBar: 0,
        originHostMs: Date.now(),
        playing: false,
        tempo: 120,
    };
}

/**
 * Guest role implementation for a live multiplayer session.
 * Connects to a Host over Hyperswarm, reconciles Yjs docs via `y-protocols/sync`,
 * streams assets directly into the local content-addressed disk cache, and
 * tracks Host wall-clock offset via `ClockSyncFilter`.
 */
export class GuestSession {
    readonly role = 'guest' as const;
    private status: SessionStatus = 'connecting';
    private readonly roomCode: string;
    private selfId: string = randomUUID();
    private selfName: string;
    private hostName: string | null = null;
    private peers: SessionPeer[] = [];
    private fileTree: FileTreeEntry[] = [];

    private swarm: Hyperswarm | null = null;
    private hostChannels: SessionChannels | null = null;
    private readonly assetCache: GuestAssetCache;
    private readonly docs: WorkspaceDocStore;

    private readonly inFlightOpens = new Map<
        string,
        Promise<{ content: string; savedContent: string; state: Uint8Array }>
    >();
    private readonly pendingRpcs = new Map<string, PendingRpc>();
    private readonly pendingAssets = new Map<string, PendingAssetDownload>();
    private welcomeWaiter: {
        resolve: () => void;
        reject: (err: Error) => void;
    } | null = null;

    private clock: SessionClockState = defaultClock();
    private readonly clockFilter = new ClockSyncFilter();
    private lastReportedOffsetMs = 0;
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private readonly burstPingTimers = new Set<ReturnType<typeof setTimeout>>();
    private readonly pingPerfStart = new Map<number, number>();
    private helloPerfStart = 0;
    private pingSeq = 0;

    private manifestReady = false;
    private manifestWaitPromise: Promise<void> | null = null;
    private disposed = false;

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly createSwarm: () => Hyperswarm,
        private readonly onDisconnect: (reason: string) => void,
        options: JoinSessionOptions,
    ) {
        this.roomCode = normalizeRoomCode(options.roomCode);
        this.selfName = options.displayName.trim().slice(0, 48) || 'Guest';
        this.assetCache = new GuestAssetCache(
            this.bridge.cacheRoot,
            this.selfId,
        );
        this.docs = new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update) => {
                if (this.hostChannels) {
                    const payload = this.docs.encodeUpdateWire(update);
                    this.hostChannels.sendYjs({ filePath, payload });
                }
            },
            onRendererUpdate: (filePath, update) => {
                this.bridge.onYjsUpdate({ filePath, update });
            },
        });
    }

    getSnapshot(): SessionSnapshot {
        return {
            clockOffsetMs: Math.round(this.clockFilter.offsetMs),
            fileTree: this.fileTree,
            hostName: this.hostName,
            peers: this.peers.map((p) => ({ ...p })),
            role: 'guest',
            roomCode: this.roomCode,
            selfId: this.selfId,
            selfName: this.selfName,
            status: this.status,
            workspaceRoot: this.assetCache.sessionWorkspaceDir,
        };
    }

    isConnected(): boolean {
        return this.status === 'connected' && !this.disposed;
    }

    getWorkspaceRoot(): string {
        return this.assetCache.sessionWorkspaceDir;
    }

    getDocContent(relativePath: string): string | null {
        return this.docs.getContent(normalizeRelativePath(relativePath));
    }

    getDocState(relativePath: string): Uint8Array | null {
        return this.docs.encodeState(normalizeRelativePath(relativePath));
    }

    private emitState(treeChanged = false): void {
        if (this.disposed) {
            return;
        }
        this.bridge.onStateChange(this.getSnapshot());
        if (treeChanged) {
            this.bridge.onWorkspaceTreeChanged?.();
        }
    }

    async start(): Promise<SessionSnapshot> {
        const topic = topicFromRoomCode(this.roomCode);
        this.emitState();

        const swarm = this.createSwarm();
        this.swarm = swarm;

        const connectedPromise = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.welcomeWaiter = null;
                reject(
                    new Error(
                        `Timed out connecting to session "${this.roomCode}". Check the room code and make sure the host is online.`,
                    ),
                );
            }, CONNECT_TIMEOUT_MS);
            this.welcomeWaiter = {
                reject: (err) => {
                    clearTimeout(timer);
                    reject(err);
                },
                resolve: () => {
                    clearTimeout(timer);
                    resolve();
                },
            };
        });

        swarm.on('connection', (socket: Duplex) => {
            if (this.disposed || this.hostChannels) {
                socket.destroy();
                return;
            }
            this.handleHostConnection(socket);
        });

        swarm.join(topic, { client: true, server: false });
        void swarm.flush();

        await connectedPromise;
        if (this.disposed) {
            throw new Error('Session cancelled');
        }
        return this.getSnapshot();
    }

    async dispose(): Promise<void> {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        for (const t of this.burstPingTimers) {
            clearTimeout(t);
        }
        this.burstPingTimers.clear();
        this.pingPerfStart.clear();

        for (const pending of this.pendingRpcs.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error('Session closed'));
        }
        this.pendingRpcs.clear();

        for (const [reqId, dl] of this.pendingAssets) {
            clearTimeout(dl.timer);
            dl.failed = true;
            this.hostChannels?.sendControl({ reqId, type: 'assetCancel' });
            dl.reject(new Error('Session closed'));
        }
        this.pendingAssets.clear();
        this.inFlightOpens.clear();

        if (this.welcomeWaiter) {
            const w = this.welcomeWaiter;
            this.welcomeWaiter = null;
            w.reject(new Error('Session cancelled'));
        }

        if (this.hostChannels) {
            const ch = this.hostChannels;
            this.hostChannels = null;
            ch.socket.destroy();
        }

        const oldSwarm = this.swarm;
        this.swarm = null;
        if (oldSwarm) {
            await oldSwarm.destroy().catch(() => {});
        }

        this.docs.dispose();
        await this.assetCache.cleanupSessionMirror();
        this.status = 'disconnected';
    }

    cleanupSyncOnQuit(): void {
        this.assetCache.cleanupSessionMirrorSync();
    }

    // -------------------------------------------------------------------------
    // Public APIs
    // -------------------------------------------------------------------------

    async openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        const normalized = normalizeRelativePath(relativePath);
        const existing = this.docs.getContent(normalized);
        const existingState = this.docs.encodeState(normalized);
        if (existing !== null && existingState !== null) {
            return {
                content: existing,
                savedContent: this.docs.getSavedContent(normalized) ?? existing,
                state: existingState,
            };
        }
        const inFlight = this.inFlightOpens.get(normalized);
        if (inFlight) {
            return inFlight;
        }

        // Create the local Y.Doc BEFORE sending `openFile` so Host's binary
        // SyncStep2 (sent ahead of rpcRes on the same Protomux stream) and any
        // concurrent live updates merge directly via Yjs CRDT without buffering.
        this.docs.ensureDoc(normalized);

        const task = (async () => {
            try {
                const res = (await this.sendRpcToHost('openFile', {
                    path: normalized,
                })) as { savedContent: string };
                if (this.disposed) {
                    throw new Error('Session closed');
                }
                this.docs.markSaved(normalized, res.savedContent);
                const content =
                    this.docs.getContent(normalized) ?? res.savedContent;
                const state =
                    this.docs.encodeState(normalized) ?? new Uint8Array();
                return { content, savedContent: res.savedContent, state };
            } catch (err) {
                this.docs.close(normalized);
                throw err;
            }
        })().finally(() => {
            this.inFlightOpens.delete(normalized);
        });

        this.inFlightOpens.set(normalized, task);
        return task;
    }

    closeFile(relativePath: string): void {
        const normalized = normalizeRelativePath(relativePath);
        this.docs.close(normalized);
        if (this.isConnected() && this.hostChannels) {
            void this.sendRpcToHost('closeFile', { path: normalized }).catch(
                () => {},
            );
        }
    }

    applyLocalYjsUpdate(relativePath: string, update: Uint8Array): void {
        if (!this.isConnected()) {
            return;
        }
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs.has(normalized)) {
            return;
        }
        this.docs.applyLocalRendererUpdate(normalized, update);
    }

    updateDisplayName(rawName: string): void {
        if (!this.isConnected() || !this.hostChannels) {
            return;
        }
        const clean = rawName.trim().slice(0, 48);
        if (!clean || clean === this.selfName) {
            return;
        }
        this.selfName = clean;
        this.peers = this.peers.map((p) =>
            p.id === this.selfId ? { ...p, name: clean } : p,
        );
        this.hostChannels.sendControl({ name: clean, type: 'renamePeer' });
        this.emitState();
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        if (!this.isConnected() || !this.hostChannels) {
            return;
        }
        let normalized: RemoteCursorState | null = null;
        if (cursor) {
            try {
                normalized = {
                    ...cursor,
                    filePath: normalizeRelativePath(cursor.filePath),
                };
            } catch {
                normalized = null;
            }
        }
        this.hostChannels.sendControlBestEffort({
            cursor: normalized,
            peerId: this.selfId,
            type: 'cursor',
        });
    }

    async saveFile(relativePath: string): Promise<{ savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        return (await this.sendRpcToHost('saveFile', {
            path: normalized,
        })) as { savedContent: string };
    }

    async writeFileContent(
        relativePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const existed = this.docs.has(normalized);
        if (!existed) {
            this.docs.ensureDoc(normalized);
        }
        try {
            const res = (await this.sendRpcToHost('writeFile', {
                content,
                path: normalized,
            })) as { path: string; savedContent: string };
            this.docs.markSaved(normalized, res.savedContent);
            return res;
        } catch (err) {
            if (!existed) {
                this.docs.close(normalized);
            }
            throw err;
        }
    }

    async createFile(
        relativePath: string,
        content = '',
    ): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        return (await this.sendRpcToHost('createFile', {
            content,
            path: normalized,
        })) as { path: string };
    }

    async createFolder(relativePath: string): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        return (await this.sendRpcToHost('createFolder', {
            path: normalized,
        })) as { path: string };
    }

    async renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        return (await this.sendRpcToHost('renamePath', {
            newPath: normalizeRelativePath(newPath),
            oldPath: normalizeRelativePath(oldPath),
        })) as { oldPath: string; newPath: string };
    }

    async deletePath(relativePath: string): Promise<void> {
        await this.sendRpcToHost('deletePath', {
            path: normalizeRelativePath(relativePath),
        });
    }

    async commitControlIntent(
        intent: SemanticControlIntent,
    ): Promise<ControlCommitResult> {
        return (await this.sendRpcToHost('controlCommit', {
            ...intent,
            bufferPath: normalizeRelativePath(intent.bufferPath),
        })) as ControlCommitResult;
    }

    async requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
    ): Promise<SessionPlaybackCommand> {
        return (await this.sendRpcToHost('playbackRun', {
            bufferPath: normalizeRelativePath(bufferPath),
            tempoMeta,
            trigger,
        })) as SessionPlaybackCommand;
    }

    async requestPlaybackStop(): Promise<SessionPlaybackCommand> {
        return (await this.sendRpcToHost(
            'playbackStop',
            {},
        )) as SessionPlaybackCommand;
    }

    async ensureAssetsForSource(source: string): Promise<void> {
        if (!this.manifestReady) {
            await this.waitForManifestReady();
        }
        await this.assetCache.ensureAssetsReferencedInSource(source, (writer) =>
            this.streamAssetFromHost(writer),
        );
    }

    async ensureAssetPath(relativePath: string): Promise<string | null> {
        let entry = this.assetCache.getEntry(relativePath);
        if (!entry && !this.manifestReady) {
            await this.waitForManifestReady();
            entry = this.assetCache.getEntry(relativePath);
        }
        if (!entry) {
            return null;
        }
        return this.assetCache.ensureAsset(entry, (writer) =>
            this.streamAssetFromHost(writer),
        );
    }

    // -------------------------------------------------------------------------
    // Host Connection & Protocol Handlers
    // -------------------------------------------------------------------------

    private async waitForManifestReady(): Promise<void> {
        if (this.manifestReady || !this.isConnected()) {
            return;
        }
        if (!this.manifestWaitPromise) {
            this.manifestWaitPromise = this.sendRpcToHost('waitManifest', {})
                .then((res) => {
                    const manifest = (
                        res as { manifest?: AssetManifestEntry[] }
                    )?.manifest;
                    if (Array.isArray(manifest)) {
                        this.assetCache.updateManifest(manifest);
                    }
                    this.manifestReady = true;
                })
                .catch(() => {})
                .finally(() => {
                    this.manifestWaitPromise = null;
                });
        }
        await this.manifestWaitPromise;
    }

    private handleHostConnection(socket: Duplex): void {
        const channels = attachSessionChannels(socket, {
            onAssetChunk: (msg) => {
                this.handleAssetChunk(msg);
            },
            onClose: () => {
                if (this.hostChannels?.socket !== socket) {
                    return;
                }
                this.hostChannels = null;
                if (this.welcomeWaiter) {
                    const w = this.welcomeWaiter;
                    this.welcomeWaiter = null;
                    w.reject(
                        new Error('Host closed connection during handshake'),
                    );
                    return;
                }
                if (this.status === 'connected' && !this.disposed) {
                    this.onDisconnect('Host disconnected');
                }
            },
            onControl: (msg) => {
                this.handleHostMessage(msg);
            },
            onYjs: (msg) => {
                let normalized: string;
                try {
                    normalized = normalizeRelativePath(msg.filePath);
                } catch {
                    return;
                }
                if (!this.docs.has(normalized)) {
                    return;
                }
                const result = this.docs.handleSyncMessage(
                    normalized,
                    msg.payload,
                );
                if (result?.reply && this.hostChannels) {
                    this.hostChannels.sendYjs({
                        filePath: normalized,
                        payload: result.reply,
                    });
                }
            },
        });
        this.hostChannels = channels;
        this.helloPerfStart = performance.now();
        channels.sendControl({
            name: this.selfName,
            t0: Date.now(),
            type: 'hello',
        });
    }

    private handleHostMessage(msg: ControlMessage): void {
        switch (msg.type) {
            case 'welcome':
                this.selfId = msg.assignedPeerId;
                this.hostName = msg.hostName;
                this.peers = msg.peers;
                this.fileTree = msg.fileTree;
                this.clock = msg.clock;
                this.manifestReady = msg.manifestReady ?? true;
                this.assetCache.updateManifest(msg.manifest);
                this.clockFilter.recordSample(
                    msg.t0,
                    msg.t1,
                    Date.now(),
                    performance.now() - this.helloPerfStart,
                );
                this.lastReportedOffsetMs = Math.round(
                    this.clockFilter.offsetMs,
                );
                this.status = 'connected';
                this.startClockSync();
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                this.emitState(true);
                if (this.welcomeWaiter) {
                    const w = this.welcomeWaiter;
                    this.welcomeWaiter = null;
                    w.resolve();
                }
                if (msg.lastPlayback && msg.lastPlayback.kind === 'run') {
                    this.bridge.onPlaybackCommand(msg.lastPlayback);
                }
                break;
            case 'peers': {
                this.peers = msg.peers;
                const hostPeer = msg.peers.find((p) => p.role === 'host');
                if (hostPeer) {
                    this.hostName = hostPeer.name;
                }
                this.emitState();
                break;
            }
            case 'tree':
                this.fileTree = msg.fileTree;
                this.emitState(true);
                break;
            case 'manifest':
                this.assetCache.updateManifest(msg.manifest);
                this.manifestReady = true;
                break;
            case 'pong': {
                const startPerf = this.pingPerfStart.get(msg.id);
                this.pingPerfStart.delete(msg.id);
                const rtt =
                    startPerf !== undefined
                        ? performance.now() - startPerf
                        : undefined;
                this.clockFilter.recordSample(msg.t0, msg.t1, Date.now(), rtt);
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                const rounded = Math.round(this.clockFilter.offsetMs);
                if (rounded !== this.lastReportedOffsetMs) {
                    this.lastReportedOffsetMs = rounded;
                    this.emitState();
                }
                break;
            }
            case 'playback':
                this.clock = msg.command.clock;
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                this.bridge.onPlaybackCommand(msg.command);
                break;
            case 'cursor':
                this.bridge.onCursor?.({
                    cursor: msg.cursor,
                    peerId: msg.peerId,
                });
                break;
            case 'fileSaved':
                this.docs.markSaved(msg.filePath, msg.content);
                this.bridge.onFileSaved(msg.filePath, msg.content);
                break;
            case 'pathRenamed':
                this.docs.rename(msg.oldPath, msg.newPath);
                this.bridge.onPathRenamed?.({
                    newPath: msg.newPath,
                    oldPath: msg.oldPath,
                });
                break;
            case 'pathDeleted':
                this.docs.delete(msg.path);
                this.bridge.onPathDeleted?.({ path: msg.path });
                break;
            case 'rpcRes': {
                const pending = this.pendingRpcs.get(msg.reqId);
                if (pending) {
                    this.pendingRpcs.delete(msg.reqId);
                    clearTimeout(pending.timer);
                    if (msg.ok) {
                        pending.resolve(msg.result);
                    } else {
                        pending.reject(
                            new Error(msg.error ?? 'Session RPC failed'),
                        );
                    }
                }
                break;
            }
            case 'assetEnd': {
                const dl = this.pendingAssets.get(msg.reqId);
                if (!dl) {
                    break;
                }
                this.pendingAssets.delete(msg.reqId);
                clearTimeout(dl.timer);
                if (!msg.ok) {
                    dl.failed = true;
                    dl.reject(new Error(msg.error ?? 'Asset transfer failed'));
                } else {
                    void dl.writeQueue.then(
                        () => {
                            if (!dl.failed) {
                                dl.resolve();
                            }
                        },
                        (err) => {
                            if (!dl.failed) {
                                dl.failed = true;
                                dl.reject(
                                    err instanceof Error
                                        ? err
                                        : new Error(String(err)),
                                );
                            }
                        },
                    );
                }
                break;
            }
            case 'hostLeaving':
                if (!this.disposed) {
                    this.onDisconnect('Host ended the session');
                }
                break;
            default:
                break;
        }
    }

    private handleAssetChunk(msg: AssetChunkMessage): void {
        const dl = this.pendingAssets.get(msg.reqId);
        if (!dl || dl.failed) {
            return;
        }
        dl.resetTimer();
        // Copy chunk bytes so any underlying Protomux slab can be reused safely.
        const copy = new Uint8Array(msg.data);
        dl.writeQueue = dl.writeQueue.then(async () => {
            if (dl.failed) {
                return;
            }
            try {
                await dl.writer.writeChunk(msg.offset, copy);
            } catch (err) {
                dl.failed = true;
                this.pendingAssets.delete(msg.reqId);
                clearTimeout(dl.timer);
                this.hostChannels?.sendControl({
                    reqId: msg.reqId,
                    type: 'assetCancel',
                });
                dl.reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    private startClockSync(): void {
        const sendPing = () => {
            if (!this.hostChannels || this.disposed) {
                return;
            }
            const id = ++this.pingSeq;
            this.pingPerfStart.set(id, performance.now());
            if (this.pingPerfStart.size > 32) {
                const oldest = this.pingPerfStart.keys().next().value;
                if (oldest !== undefined) {
                    this.pingPerfStart.delete(oldest);
                }
            }
            this.hostChannels.sendControl({
                id,
                t0: Date.now(),
                type: 'ping',
            });
        };
        sendPing();
        for (const delay of [120, 350]) {
            const t = setTimeout(() => {
                this.burstPingTimers.delete(t);
                sendPing();
            }, delay);
            this.burstPingTimers.add(t);
        }
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
        }
        this.pingTimer = setInterval(sendPing, CLOCK_PING_INTERVAL_MS);
    }

    private sendRpcToHost(method: string, params: unknown): Promise<unknown> {
        if (!this.hostChannels || this.disposed) {
            return Promise.reject(new Error('Not connected to session host'));
        }
        const reqId = randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingRpcs.delete(reqId);
                reject(new Error(`Session RPC "${method}" timed out`));
            }, RPC_TIMEOUT_MS);
            this.pendingRpcs.set(reqId, { reject, resolve, timer });
            this.hostChannels!.sendControl({
                method,
                params,
                reqId,
                type: 'rpcReq',
            });
        });
    }

    private streamAssetFromHost(writer: AssetBlobWriter): Promise<void> {
        if (!this.hostChannels || this.disposed) {
            return Promise.reject(new Error('Not connected to session host'));
        }
        const reqId = randomUUID();
        return new Promise<void>((resolve, reject) => {
            const onTimeout = () => {
                const active = this.pendingAssets.get(reqId);
                if (!active) {
                    return;
                }
                active.failed = true;
                this.pendingAssets.delete(reqId);
                this.hostChannels?.sendControl({ reqId, type: 'assetCancel' });
                reject(
                    new Error(
                        `Timed out downloading asset ${writer.expectedSha256}`,
                    ),
                );
            };
            const dl: PendingAssetDownload = {
                failed: false,
                reject,
                resetTimer: () => {
                    clearTimeout(dl.timer);
                    dl.timer = setTimeout(
                        onTimeout,
                        ASSET_INACTIVITY_TIMEOUT_MS,
                    );
                },
                resolve,
                timer: setTimeout(onTimeout, ASSET_INACTIVITY_TIMEOUT_MS),
                writeQueue: Promise.resolve(),
                writer,
            };
            this.pendingAssets.set(reqId, dl);
            this.hostChannels!.sendControl({
                reqId,
                sha256: writer.expectedSha256,
                type: 'assetReq',
            });
        });
    }
}
