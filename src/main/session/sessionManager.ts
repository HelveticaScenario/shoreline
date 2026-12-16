import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import Hyperswarm from 'hyperswarm';
import type { QueuedTrigger, SessionClockConfig } from '@modular/core';
import type { CodeStyle } from '@shoreline/lang';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    HostSessionOptions,
    JoinSessionOptions,
    LocalTextChange,
    RemoteCursorState,
    SemanticControlIntent,
    SessionClockState,
    SessionPeer,
    SessionPlaybackCommand,
    SessionRole,
    SessionSnapshot,
    SessionStatus,
    SessionTextDeltaEvent,
} from '../../shared/sessionTypes';
import { GuestAssetCache, HostAssetStore } from './assetStore';
import { barAtHostMs, ClockSyncFilter, toLocalClockConfig } from './clockSync';
import { computeSemanticControlCommit } from './controlCommit';
import {
    encodeAssetChunkFrame,
    encodeJsonFrame,
    encodeYjsFrame,
    FrameDecoder,
    TAG_ASSET_CHUNK,
    TAG_JSON,
    TAG_YJS,
} from './framing';
import {
    generateRoomCode,
    normalizeRoomCode,
    topicFromRoomCode,
} from './roomCode';
import { WorkspaceDocStore } from './workspaceDoc';

const PEER_COLORS = [
    '#5ec2f2',
    '#f29d5e',
    '#7bd88f',
    '#e378c6',
    '#e8cf58',
    '#9a8cff',
    '#5fe0c8',
    '#f26d6d',
];

const RPC_TIMEOUT_MS = 15_000;
const ASSET_TIMEOUT_MS = 60_000;
const CLOCK_PING_INTERVAL_MS = 2_500;
const PLAY_START_LEAD_MS = 220;

export interface SessionHostBridge {
    cacheRoot: string;
    getHostWorkspaceRoot: () => string | null;
    listWorkspaceTree: (root: string) => Promise<FileTreeEntry[]>;
    getCodeStyle: () => CodeStyle;
    onStateChange: (snapshot: SessionSnapshot) => void;
    onTextDelta: (event: SessionTextDeltaEvent) => void;
    onPlaybackCommand: (command: SessionPlaybackCommand) => void;
    onClockConfig: (config: SessionClockConfig | null) => void;
    onFileSaved: (filePath: string, content: string) => void;
    onHostFileMutated?: () => void;
}

type ControlMessage =
    | { type: 'hello'; peerId: string; name: string }
    | {
          type: 'welcome';
          hostId: string;
          hostName: string;
          assignedColor: string;
          peers: SessionPeer[];
          fileTree: FileTreeEntry[];
          manifest: AssetManifestEntry[];
          clock: SessionClockState;
          lastPlayback: SessionPlaybackCommand | null;
      }
    | { type: 'peers'; peers: SessionPeer[] }
    | { type: 'tree'; fileTree: FileTreeEntry[] }
    | { type: 'manifest'; manifest: AssetManifestEntry[] }
    | { type: 'ping'; id: number; t0: number }
    | { type: 'pong'; id: number; t0: number; t1: number }
    | { type: 'clock'; clock: SessionClockState }
    | { type: 'playback'; command: SessionPlaybackCommand }
    | { type: 'cursor'; peerId: string; cursor: RemoteCursorState | null }
    | { type: 'fileSaved'; filePath: string; content: string }
    | { type: 'rpcReq'; reqId: string; method: string; params: unknown }
    | {
          type: 'rpcRes';
          reqId: string;
          ok: boolean;
          result?: unknown;
          error?: string;
      }
    | { type: 'assetReq'; reqId: string; sha256: string }
    | { type: 'assetEnd'; reqId: string; ok: boolean; error?: string }
    | { type: 'hostLeaving' };

interface ConnectedGuest {
    socket: Duplex;
    peer: SessionPeer;
    decoder: FrameDecoder;
}

interface PendingRpc {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

interface PendingAssetDownload {
    chunks: Array<{ offset: number; data: Uint8Array }>;
    resolve: (data: Uint8Array) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

function parseBootstrapEnv():
    Array<{ host: string; port: number }> | undefined {
    const raw = process.env.MODULAR_SESSION_BOOTSTRAP?.trim();
    if (!raw) {
        return undefined;
    }
    const nodes: Array<{ host: string; port: number }> = [];
    for (const part of raw.split(',')) {
        const trimmed = part.trim();
        const idx = trimmed.lastIndexOf(':');
        if (idx <= 0) {
            continue;
        }
        const host = trimmed.slice(0, idx);
        const port = Number(trimmed.slice(idx + 1));
        if (host && Number.isInteger(port) && port > 0) {
            nodes.push({ host, port });
        }
    }
    return nodes.length > 0 ? nodes : undefined;
}

/** Normalize a workspace-relative path to POSIX format without leading slash. */
export function normalizeRelativePath(relPath: string): string {
    const posix = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const normalized = path.posix.normalize(posix);
    if (
        normalized === '.' ||
        normalized === '' ||
        normalized.startsWith('..') ||
        path.posix.isAbsolute(normalized)
    ) {
        throw new Error(`Invalid workspace-relative path: ${relPath}`);
    }
    return normalized;
}

function resolveInsideWorkspace(
    workspaceRoot: string,
    relPath: string,
): string {
    const normalized = normalizeRelativePath(relPath);
    const rootResolved = path.resolve(workspaceRoot);
    const full = path.resolve(rootResolved, normalized);
    if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) {
        throw new Error(`Path escapes workspace: ${relPath}`);
    }
    return full;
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
 * Host-authoritative P2P multiplayer session manager over Hyperswarm + Yjs.
 */
export class SessionManager {
    private status: SessionStatus = 'disconnected';
    private role: SessionRole | null = null;
    private roomCode: string | null = null;
    private selfId: string | null = null;
    private selfName = '';
    private selfColor = PEER_COLORS[0];
    private hostName: string | null = null;
    private lastError: string | undefined;

    private swarm: Hyperswarm | null = null;
    private hostSocket: Duplex | null = null;
    private readonly guests = new Map<string, ConnectedGuest>();
    private peers: SessionPeer[] = [];
    private fileTree: FileTreeEntry[] = [];
    private hostWorkspaceRoot: string | null = null;

    private hostAssetStore: HostAssetStore | null = null;
    private guestAssetCache: GuestAssetCache | null = null;
    private docs: WorkspaceDocStore | null = null;

    private clock: SessionClockState = defaultClock();
    private readonly clockFilter = new ClockSyncFilter();
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private pingSeq = 0;
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private colorCounter = 1;

    private readonly pendingRpcs = new Map<string, PendingRpc>();
    private readonly pendingAssets = new Map<string, PendingAssetDownload>();
    private welcomeWaiter: {
        resolve: () => void;
        reject: (err: Error) => void;
    } | null = null;

    /** Strict FIFO serialization queue for semantic control commits on the Host. */
    private controlCommitQueue: Promise<unknown> = Promise.resolve();

    constructor(private readonly bridge: SessionHostBridge) {}

    getSnapshot(): SessionSnapshot {
        const workspaceRoot =
            this.role === 'host'
                ? this.hostWorkspaceRoot
                : (this.guestAssetCache?.sessionWorkspaceDir ?? null);
        return {
            clockOffsetMs: Math.round(this.clockFilter.offsetMs),
            error: this.lastError,
            fileTree: this.fileTree,
            hostName: this.hostName,
            peers: this.peers.map((p) => ({ ...p })),
            role: this.role,
            roomCode: this.roomCode,
            selfId: this.selfId,
            selfName: this.selfName,
            status: this.status,
            workspaceRoot,
        };
    }

    isConnected(): boolean {
        return this.status === 'connected' && this.role !== null;
    }

    getRole(): SessionRole | null {
        return this.role;
    }

    getSessionWorkspaceRoot(): string | null {
        return this.role === 'host'
            ? this.hostWorkspaceRoot
            : (this.guestAssetCache?.sessionWorkspaceDir ?? null);
    }

    getDocContent(relativePath: string): string | null {
        return (
            this.docs?.getContent(normalizeRelativePath(relativePath)) ?? null
        );
    }

    private emitState(): void {
        this.bridge.onStateChange(this.getSnapshot());
    }

    private createDocStore(): WorkspaceDocStore {
        return new WorkspaceDocStore({
            onLocalUpdate: (filePath, update) => {
                const frame = encodeYjsFrame(filePath, update);
                if (this.role === 'host') {
                    this.broadcastRaw(frame);
                } else if (this.hostSocket) {
                    this.safeWrite(this.hostSocket, frame);
                }
            },
            onTextDelta: (filePath, ops, fullContent) => {
                this.bridge.onTextDelta({ filePath, fullContent, ops });
            },
        });
    }

    private createSwarm(): Hyperswarm {
        const bootstrap = parseBootstrapEnv();
        return bootstrap ? new Hyperswarm({ bootstrap }) : new Hyperswarm();
    }

    async hostSession(options: HostSessionOptions): Promise<SessionSnapshot> {
        await this.leaveSession();

        const workspaceRoot = this.bridge.getHostWorkspaceRoot();
        if (!workspaceRoot) {
            throw new Error(
                'Open a workspace folder before hosting a multiplayer session',
            );
        }

        const roomCode = options.roomCode
            ? normalizeRoomCode(options.roomCode)
            : generateRoomCode();
        const topic = topicFromRoomCode(roomCode);

        this.status = 'connecting';
        this.role = 'host';
        this.roomCode = roomCode;
        this.selfId = randomUUID();
        this.selfName = options.displayName.trim() || 'Host';
        this.selfColor = PEER_COLORS[0];
        this.hostName = this.selfName;
        this.hostWorkspaceRoot = workspaceRoot;
        this.lastError = undefined;
        this.colorCounter = 1;
        this.clock = defaultClock();
        this.clockFilter.reset();
        this.lastPlayback = null;

        this.peers = [
            {
                color: this.selfColor,
                id: this.selfId,
                name: this.selfName,
                role: 'host',
            },
        ];

        this.docs = this.createDocStore();
        this.fileTree = await this.bridge.listWorkspaceTree(workspaceRoot);
        this.hostAssetStore = new HostAssetStore(workspaceRoot);
        await this.hostAssetStore.rebuildManifest(this.fileTree);

        this.emitState();

        const swarm = this.createSwarm();
        this.swarm = swarm;

        swarm.on('connection', (socket: Duplex) => {
            this.handleHostConnection(socket);
        });

        const discovery = swarm.join(topic, { client: false, server: true });
        await discovery.flushed();

        this.status = 'connected';
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.emitState();
        return this.getSnapshot();
    }

    async joinSession(options: JoinSessionOptions): Promise<SessionSnapshot> {
        await this.leaveSession();

        const roomCode = normalizeRoomCode(options.roomCode);
        const topic = topicFromRoomCode(roomCode);

        this.status = 'connecting';
        this.role = 'guest';
        this.roomCode = roomCode;
        this.selfId = randomUUID();
        this.selfName = options.displayName.trim() || 'Guest';
        this.lastError = undefined;
        this.clockFilter.reset();
        this.peers = [];
        this.fileTree = [];

        this.docs = this.createDocStore();
        this.guestAssetCache = new GuestAssetCache(
            this.bridge.cacheRoot,
            this.selfId,
        );
        this.emitState();

        const swarm = this.createSwarm();
        this.swarm = swarm;

        const connectedPromise = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.welcomeWaiter = null;
                reject(
                    new Error(
                        `Timed out connecting to session "${roomCode}". Check the room code and make sure the host is online.`,
                    ),
                );
            }, 25_000);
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
            if (this.hostSocket) {
                socket.destroy();
                return;
            }
            this.handleGuestConnection(socket);
        });

        swarm.join(topic, { client: true, server: false });
        void swarm.flush();

        try {
            await connectedPromise;
        } catch (err) {
            await this.leaveSession();
            this.lastError = err instanceof Error ? err.message : String(err);
            this.emitState();
            throw err;
        }

        return this.getSnapshot();
    }

    async leaveSession(): Promise<void> {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.role === 'host') {
            this.broadcastJson({ type: 'hostLeaving' });
        }
        for (const pending of this.pendingRpcs.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error('Session closed'));
        }
        this.pendingRpcs.clear();
        for (const pending of this.pendingAssets.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error('Session closed'));
        }
        this.pendingAssets.clear();

        if (this.welcomeWaiter) {
            this.welcomeWaiter.reject(new Error('Session cancelled'));
            this.welcomeWaiter = null;
        }

        for (const guest of this.guests.values()) {
            guest.socket.destroy();
        }
        this.guests.clear();
        if (this.hostSocket) {
            this.hostSocket.destroy();
            this.hostSocket = null;
        }

        const oldSwarm = this.swarm;
        this.swarm = null;
        if (oldSwarm) {
            await oldSwarm.destroy().catch(() => {});
        }

        this.docs?.dispose();
        this.docs = null;
        this.hostAssetStore = null;

        const oldCache = this.guestAssetCache;
        this.guestAssetCache = null;
        if (oldCache) {
            await oldCache.cleanupSessionMirror();
        }

        const wasActive = this.status !== 'disconnected';
        this.status = 'disconnected';
        this.role = null;
        this.roomCode = null;
        this.selfId = null;
        this.hostName = null;
        this.hostWorkspaceRoot = null;
        this.peers = [];
        this.fileTree = [];
        this.lastPlayback = null;
        this.clockFilter.reset();
        this.bridge.onClockConfig(null);

        if (wasActive) {
            this.emitState();
        }
    }

    // -------------------------------------------------------------------------
    // Public Workspace, Editing, Playback, Asset, and Control APIs
    // -------------------------------------------------------------------------

    /**
     * Open a workspace-relative file in the session, ensuring its Yjs doc is
     * hydrated and returning its live content + last-saved content.
     */
    async openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs) {
            throw new Error('No active session');
        }
        if (this.role === 'host') {
            return this.hostLoadFile(normalized);
        }
        const existing = this.docs.getContent(normalized);
        if (existing !== null) {
            return {
                content: existing,
                savedContent: this.docs.getSavedContent(normalized) ?? existing,
            };
        }
        const res = (await this.sendRpcToHost('openFile', {
            path: normalized,
        })) as {
            stateBase64: string;
            savedContent: string;
        };
        const state = Buffer.from(res.stateBase64, 'base64');
        this.docs.applyRemoteUpdate(normalized, new Uint8Array(state), true);
        this.docs.markSaved(normalized, res.savedContent);
        const content = this.docs.getContent(normalized) ?? res.savedContent;
        return { content, savedContent: res.savedContent };
    }

    /** Seed or sync a file the Host already had open locally (including dirty text). */
    seedHostBuffer(
        relativePath: string,
        content: string,
        savedContent: string,
    ): void {
        if (this.role !== 'host' || !this.docs) {
            return;
        }
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs.has(normalized)) {
            this.docs.ensureDoc(normalized, content);
            this.docs.markSaved(normalized, savedContent);
        }
    }

    applyLocalTextChanges(
        relativePath: string,
        changes: readonly LocalTextChange[],
    ): void {
        if (!this.docs || !this.isConnected()) {
            return;
        }
        const normalized = normalizeRelativePath(relativePath);
        this.docs.applyLocalChanges(normalized, changes);
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        if (!this.isConnected() || !this.selfId) {
            return;
        }
        const normalizedCursor = cursor
            ? { ...cursor, filePath: normalizeRelativePath(cursor.filePath) }
            : null;
        this.applyPeerCursor(this.selfId, normalizedCursor);
        const msg: ControlMessage = {
            cursor: normalizedCursor,
            peerId: this.selfId,
            type: 'cursor',
        };
        if (this.role === 'host') {
            this.broadcastJson(msg);
        } else if (this.hostSocket) {
            this.sendJson(this.hostSocket, msg);
        }
    }

    async saveFile(relativePath: string): Promise<{ savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        if (this.role === 'host') {
            return this.hostSaveFile(normalized);
        }
        return (await this.sendRpcToHost('saveFile', {
            path: normalized,
        })) as { savedContent: string };
    }

    async createFile(
        relativePath: string,
        content = '',
    ): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        if (this.role === 'host') {
            await this.hostCreateFile(normalized, content);
            return { path: normalized };
        }
        return (await this.sendRpcToHost('createFile', {
            content,
            path: normalized,
        })) as { path: string };
    }

    async createFolder(relativePath: string): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        if (this.role === 'host') {
            await this.hostCreateFolder(normalized);
            return { path: normalized };
        }
        return (await this.sendRpcToHost('createFolder', {
            path: normalized,
        })) as { path: string };
    }

    async renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        const oldNorm = normalizeRelativePath(oldPath);
        const newNorm = normalizeRelativePath(newPath);
        if (this.role === 'host') {
            await this.hostRenamePath(oldNorm, newNorm);
            return { newPath: newNorm, oldPath: oldNorm };
        }
        return (await this.sendRpcToHost('renamePath', {
            newPath: newNorm,
            oldPath: oldNorm,
        })) as { oldPath: string; newPath: string };
    }

    async deletePath(relativePath: string): Promise<void> {
        const normalized = normalizeRelativePath(relativePath);
        if (this.role === 'host') {
            await this.hostDeletePath(normalized);
            return;
        }
        await this.sendRpcToHost('deletePath', { path: normalized });
    }

    /**
     * Commit a live control change on mouse-up (or toggle click).
     * Always executes sequentially on the Host against the freshest AST.
     */
    async commitControlIntent(
        intent: SemanticControlIntent,
    ): Promise<ControlCommitResult> {
        const normalizedIntent: SemanticControlIntent = {
            ...intent,
            bufferPath: normalizeRelativePath(intent.bufferPath),
        };
        if (this.role === 'host') {
            return this.enqueueHostControlCommit(normalizedIntent);
        }
        return (await this.sendRpcToHost(
            'controlCommit',
            normalizedIntent,
        )) as ControlCommitResult;
    }

    /** Request synced Play / Update for `bufferPath` across all peers. */
    async requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
    ): Promise<SessionPlaybackCommand> {
        const normalized = normalizeRelativePath(bufferPath);
        if (this.role === 'host') {
            return this.hostExecutePlaybackRun(
                normalized,
                trigger,
                this.selfId ?? 'host',
                tempoMeta,
            );
        }
        return (await this.sendRpcToHost('playbackRun', {
            bufferPath: normalized,
            tempoMeta,
            trigger,
        })) as SessionPlaybackCommand;
    }

    /** Request synced Stop across all peers. */
    async requestPlaybackStop(): Promise<SessionPlaybackCommand> {
        if (this.role === 'host') {
            return this.hostExecutePlaybackStop(this.selfId ?? 'host');
        }
        return (await this.sendRpcToHost(
            'playbackStop',
            {},
        )) as SessionPlaybackCommand;
    }

    /** Ensure every asset referenced by `source` is cached locally on a Guest. */
    async ensureAssetsForSource(source: string): Promise<void> {
        if (this.role !== 'guest' || !this.guestAssetCache) {
            return;
        }
        await this.guestAssetCache.ensureAssetsReferencedInSource(
            source,
            (sha256) => this.fetchAssetBlobFromHost(sha256),
        );
    }

    /** Ensure one specific workspace-relative asset is materialized on a Guest. */
    async ensureAssetPath(relativePath: string): Promise<string | null> {
        if (this.role !== 'guest' || !this.guestAssetCache) {
            return null;
        }
        const entry = this.guestAssetCache.getEntry(relativePath);
        if (!entry) {
            return null;
        }
        return this.guestAssetCache.ensureAsset(entry, (sha256) =>
            this.fetchAssetBlobFromHost(sha256),
        );
    }

    /** Refresh tree and asset manifest when Host's local disk watcher fires. */
    async refreshHostWorkspace(): Promise<void> {
        if (
            this.role !== 'host' ||
            !this.hostWorkspaceRoot ||
            !this.hostAssetStore
        ) {
            return;
        }
        this.fileTree = await this.bridge.listWorkspaceTree(
            this.hostWorkspaceRoot,
        );
        const manifest = await this.hostAssetStore.rebuildManifest(
            this.fileTree,
        );
        this.broadcastJson({ fileTree: this.fileTree, type: 'tree' });
        this.broadcastJson({ manifest, type: 'manifest' });
        this.emitState();
    }

    // -------------------------------------------------------------------------
    // Host-Side Operations
    // -------------------------------------------------------------------------

    private async hostLoadFile(
        normalizedPath: string,
    ): Promise<{ content: string; savedContent: string }> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const existing = this.docs.getContent(normalizedPath);
        if (existing !== null) {
            return {
                content: existing,
                savedContent:
                    this.docs.getSavedContent(normalizedPath) ?? existing,
            };
        }
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        const diskContent = await fsp.readFile(absPath, 'utf8');
        this.docs.ensureDoc(normalizedPath, diskContent);
        this.docs.markSaved(normalizedPath, diskContent);
        return { content: diskContent, savedContent: diskContent };
    }

    private async hostSaveFile(
        normalizedPath: string,
    ): Promise<{ savedContent: string }> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const loaded = await this.hostLoadFile(normalizedPath);
        const content = this.docs.getContent(normalizedPath) ?? loaded.content;
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        await fsp.mkdir(path.dirname(absPath), { recursive: true });
        await fsp.writeFile(absPath, content, 'utf8');
        this.docs.markSaved(normalizedPath, content);
        this.bridge.onFileSaved(normalizedPath, content);
        this.broadcastJson({
            content,
            filePath: normalizedPath,
            type: 'fileSaved',
        });
        this.bridge.onHostFileMutated?.();
        return { savedContent: content };
    }

    private async hostCreateFile(
        normalizedPath: string,
        content: string,
    ): Promise<void> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        if (fs.existsSync(absPath)) {
            throw new Error(`File already exists: ${normalizedPath}`);
        }
        await fsp.mkdir(path.dirname(absPath), { recursive: true });
        await fsp.writeFile(absPath, content, 'utf8');
        this.docs.ensureDoc(normalizedPath, content);
        this.docs.markSaved(normalizedPath, content);
        await this.refreshHostWorkspace();
        this.bridge.onHostFileMutated?.();
    }

    private async hostCreateFolder(normalizedPath: string): Promise<void> {
        if (!this.hostWorkspaceRoot) {
            throw new Error('Host workspace not active');
        }
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        await fsp.mkdir(absPath, { recursive: true });
        await this.refreshHostWorkspace();
        this.bridge.onHostFileMutated?.();
    }

    private async hostRenamePath(
        oldNorm: string,
        newNorm: string,
    ): Promise<void> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const absOld = resolveInsideWorkspace(this.hostWorkspaceRoot, oldNorm);
        const absNew = resolveInsideWorkspace(this.hostWorkspaceRoot, newNorm);
        await fsp.mkdir(path.dirname(absNew), { recursive: true });
        await fsp.rename(absOld, absNew);
        this.docs.rename(oldNorm, newNorm);
        await this.refreshHostWorkspace();
        this.bridge.onHostFileMutated?.();
    }

    private async hostDeletePath(normalizedPath: string): Promise<void> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        await fsp.rm(absPath, { force: true, recursive: true });
        this.docs.delete(normalizedPath);
        await this.refreshHostWorkspace();
        this.bridge.onHostFileMutated?.();
    }

    /**
     * Strictly serialize every semantic control commit on the Host.
     * Each intent runs only after the prior intent's atomic Yjs edit has
     * settled, guaranteeing zero interleaved characters or broken syntax.
     */
    private enqueueHostControlCommit(
        intent: SemanticControlIntent,
    ): Promise<ControlCommitResult> {
        const task = this.controlCommitQueue.then(async () => {
            if (!this.docs) {
                return {
                    applied: false,
                    reason: 'missing',
                } satisfies ControlCommitResult;
            }
            const loaded = await this.hostLoadFile(intent.bufferPath);
            const currentSource =
                this.docs.getContent(intent.bufferPath) ?? loaded.content;
            const computed = computeSemanticControlCommit(
                currentSource,
                intent,
                this.bridge.getCodeStyle(),
            );
            if (computed.result.applied && computed.edit) {
                this.docs.applyHostAtomicEdit(
                    intent.bufferPath,
                    computed.edit.start,
                    computed.edit.end,
                    computed.edit.text,
                );
            }
            return computed.result;
        });
        this.controlCommitQueue = task.catch(() => {});
        return task;
    }

    private async hostExecutePlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        senderId: string,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
    ): Promise<SessionPlaybackCommand> {
        const loaded = await this.hostLoadFile(bufferPath);
        const source = this.docs?.getContent(bufferPath) ?? loaded.content;
        const now = Date.now();

        const nextTempo = tempoMeta?.tempo ?? this.clock.tempo;
        const nextNum = tempoMeta?.numerator ?? this.clock.numerator;
        const nextDen = tempoMeta?.denominator ?? this.clock.denominator;

        let atBar: number | undefined;
        if (!this.clock.playing) {
            // Anchor bar 0 slightly in the future so every peer receives,
            // compiles, and releases playback on the exact same bar boundary.
            this.clock = {
                denominator: nextDen,
                numerator: nextNum,
                originBar: 0,
                originHostMs: now + PLAY_START_LEAD_MS,
                playing: true,
                tempo: nextTempo,
            };
            atBar = 0;
        } else {
            const currentBar = barAtHostMs(this.clock, now);
            if (
                nextTempo !== this.clock.tempo ||
                nextNum !== this.clock.numerator ||
                nextDen !== this.clock.denominator
            ) {
                this.clock = {
                    denominator: nextDen,
                    numerator: nextNum,
                    originBar: currentBar,
                    originHostMs: now,
                    playing: true,
                    tempo: nextTempo,
                };
            }
            if (trigger === 'NextBar') {
                atBar = Math.ceil(currentBar + 0.15);
            } else if (trigger === 'NextBeat') {
                const beatStep = 1 / Math.max(1, this.clock.numerator);
                atBar = Math.ceil((currentBar + 0.08) / beatStep) * beatStep;
            }
        }

        const command: SessionPlaybackCommand = {
            atBar,
            bufferPath,
            clock: { ...this.clock },
            kind: 'run',
            senderId,
            seq: ++this.playbackSeq,
            source,
            trigger,
        };
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastJson({ command, type: 'playback' });
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    private hostExecutePlaybackStop(senderId: string): SessionPlaybackCommand {
        const now = Date.now();
        this.clock = {
            ...this.clock,
            originBar: barAtHostMs(this.clock, now),
            originHostMs: now,
            playing: false,
        };
        const command: SessionPlaybackCommand = {
            clock: { ...this.clock },
            kind: 'stop',
            senderId,
            seq: ++this.playbackSeq,
        };
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastJson({ command, type: 'playback' });
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    // -------------------------------------------------------------------------
    // Connection Handling
    // -------------------------------------------------------------------------

    private handleHostConnection(socket: Duplex): void {
        const decoder = new FrameDecoder();
        let peerId: string | null = null;

        socket.on('data', (chunk: Buffer) => {
            let frames;
            try {
                frames = decoder.push(chunk);
            } catch {
                socket.destroy();
                return;
            }
            for (const frame of frames) {
                if (frame.tag === TAG_JSON) {
                    const msg = frame.json as ControlMessage;
                    if (msg.type === 'hello') {
                        peerId = msg.peerId;
                        const color =
                            PEER_COLORS[
                                this.colorCounter++ % PEER_COLORS.length
                            ];
                        const peer: SessionPeer = {
                            color,
                            id: msg.peerId,
                            name: msg.name || 'Guest',
                            role: 'guest',
                        };
                        this.guests.set(peer.id, { decoder, peer, socket });
                        this.peers = [
                            ...this.peers.filter((p) => p.id !== peer.id),
                            peer,
                        ];
                        this.sendJson(socket, {
                            assignedColor: color,
                            clock: this.clock,
                            fileTree: this.fileTree,
                            hostId: this.selfId ?? 'host',
                            hostName: this.selfName,
                            lastPlayback: this.lastPlayback,
                            manifest: this.hostAssetStore?.getManifest() ?? [],
                            peers: this.peers,
                            type: 'welcome',
                        });
                        this.broadcastPeers();
                        this.emitState();
                    } else if (peerId) {
                        void this.handleHostMessage(peerId, socket, msg);
                    }
                } else if (frame.tag === TAG_YJS && peerId) {
                    const normalized = normalizeRelativePath(frame.filePath);
                    this.docs?.applyRemoteUpdate(normalized, frame.update);
                    // Relay Yjs update to all other guests.
                    const raw = encodeYjsFrame(normalized, frame.update);
                    for (const [id, guest] of this.guests) {
                        if (id !== peerId) {
                            this.safeWrite(guest.socket, raw);
                        }
                    }
                }
            }
        });

        const cleanup = () => {
            if (!peerId) {
                return;
            }
            if (this.guests.delete(peerId)) {
                this.peers = this.peers.filter((p) => p.id !== peerId);
                this.broadcastPeers();
                this.emitState();
            }
        };
        socket.on('close', cleanup);
        socket.on('error', cleanup);
    }

    private async handleHostMessage(
        peerId: string,
        socket: Duplex,
        msg: ControlMessage,
    ): Promise<void> {
        switch (msg.type) {
            case 'ping':
                this.sendJson(socket, {
                    id: msg.id,
                    t0: msg.t0,
                    t1: Date.now(),
                    type: 'pong',
                });
                break;
            case 'cursor':
                this.applyPeerCursor(peerId, msg.cursor);
                for (const [id, guest] of this.guests) {
                    if (id !== peerId) {
                        this.sendJson(guest.socket, {
                            cursor: msg.cursor,
                            peerId,
                            type: 'cursor',
                        });
                    }
                }
                break;
            case 'assetReq':
                await this.streamAssetToGuest(socket, msg.reqId, msg.sha256);
                break;
            case 'rpcReq':
                await this.handleHostRpc(
                    peerId,
                    socket,
                    msg.reqId,
                    msg.method,
                    msg.params,
                );
                break;
            default:
                break;
        }
    }

    private async streamAssetToGuest(
        socket: Duplex,
        reqId: string,
        sha256: string,
    ): Promise<void> {
        if (!this.hostAssetStore) {
            this.sendJson(socket, {
                error: 'Host asset store unavailable',
                ok: false,
                reqId,
                type: 'assetEnd',
            });
            return;
        }
        try {
            for await (const chunk of this.hostAssetStore.readChunks(sha256)) {
                if (socket.destroyed) {
                    return;
                }
                this.safeWrite(
                    socket,
                    encodeAssetChunkFrame(reqId, chunk.offset, chunk.data),
                );
            }
            this.sendJson(socket, { ok: true, reqId, type: 'assetEnd' });
        } catch (err) {
            this.sendJson(socket, {
                error: err instanceof Error ? err.message : String(err),
                ok: false,
                reqId,
                type: 'assetEnd',
            });
        }
    }

    private async handleHostRpc(
        peerId: string,
        socket: Duplex,
        reqId: string,
        method: string,
        params: unknown,
    ): Promise<void> {
        try {
            let result: unknown;
            const p = (params ?? {}) as Record<string, unknown>;
            switch (method) {
                case 'openFile': {
                    const normalized = normalizeRelativePath(String(p.path));
                    const loaded = await this.hostLoadFile(normalized);
                    const state = this.docs?.encodeState(normalized);
                    result = {
                        savedContent: loaded.savedContent,
                        stateBase64: state
                            ? Buffer.from(state).toString('base64')
                            : '',
                    };
                    break;
                }
                case 'saveFile':
                    result = await this.hostSaveFile(
                        normalizeRelativePath(String(p.path)),
                    );
                    break;
                case 'createFile': {
                    const target = normalizeRelativePath(String(p.path));
                    await this.hostCreateFile(
                        target,
                        typeof p.content === 'string' ? p.content : '',
                    );
                    result = { path: target };
                    break;
                }
                case 'createFolder': {
                    const target = normalizeRelativePath(String(p.path));
                    await this.hostCreateFolder(target);
                    result = { path: target };
                    break;
                }
                case 'renamePath': {
                    const oldPath = normalizeRelativePath(String(p.oldPath));
                    const newPath = normalizeRelativePath(String(p.newPath));
                    await this.hostRenamePath(oldPath, newPath);
                    result = { newPath, oldPath };
                    break;
                }
                case 'deletePath':
                    await this.hostDeletePath(
                        normalizeRelativePath(String(p.path)),
                    );
                    result = { ok: true };
                    break;
                case 'controlCommit': {
                    const intent = params as SemanticControlIntent;
                    result = await this.enqueueHostControlCommit({
                        ...intent,
                        bufferPath: normalizeRelativePath(intent.bufferPath),
                    });
                    break;
                }
                case 'playbackRun':
                    result = await this.hostExecutePlaybackRun(
                        normalizeRelativePath(String(p.bufferPath)),
                        (p.trigger as QueuedTrigger) ?? 'Immediate',
                        peerId,
                        p.tempoMeta as
                            | {
                                  tempo: number;
                                  numerator: number;
                                  denominator: number;
                              }
                            | undefined,
                    );
                    break;
                case 'playbackStop':
                    result = this.hostExecutePlaybackStop(peerId);
                    break;
                default:
                    throw new Error(`Unknown RPC method: ${method}`);
            }
            this.sendJson(socket, { ok: true, reqId, result, type: 'rpcRes' });
        } catch (err) {
            this.sendJson(socket, {
                error: err instanceof Error ? err.message : String(err),
                ok: false,
                reqId,
                type: 'rpcRes',
            });
        }
    }

    private handleGuestConnection(socket: Duplex): void {
        this.hostSocket = socket;
        const decoder = new FrameDecoder();

        socket.on('data', (chunk: Buffer) => {
            let frames;
            try {
                frames = decoder.push(chunk);
            } catch {
                socket.destroy();
                return;
            }
            for (const frame of frames) {
                if (frame.tag === TAG_JSON) {
                    this.handleGuestMessage(frame.json as ControlMessage);
                } else if (frame.tag === TAG_YJS) {
                    const normalized = normalizeRelativePath(frame.filePath);
                    this.docs?.applyRemoteUpdate(normalized, frame.update);
                } else if (frame.tag === TAG_ASSET_CHUNK) {
                    const dl = this.pendingAssets.get(frame.reqId);
                    if (dl) {
                        dl.chunks.push({
                            data: frame.data,
                            offset: frame.offset,
                        });
                    }
                }
            }
        });

        const onDisconnect = () => {
            if (this.hostSocket !== socket) {
                return;
            }
            this.hostSocket = null;
            if (this.welcomeWaiter) {
                this.welcomeWaiter.reject(
                    new Error('Disconnected before joining session'),
                );
                this.welcomeWaiter = null;
            } else if (this.status === 'connected') {
                this.lastError = 'Host disconnected';
                void this.leaveSession();
            }
        };
        socket.on('close', onDisconnect);
        socket.on('error', onDisconnect);

        this.sendJson(socket, {
            name: this.selfName,
            peerId: this.selfId ?? randomUUID(),
            type: 'hello',
        });
    }

    private handleGuestMessage(msg: ControlMessage): void {
        switch (msg.type) {
            case 'welcome':
                this.hostName = msg.hostName;
                this.selfColor = msg.assignedColor;
                this.peers = msg.peers;
                this.fileTree = msg.fileTree;
                this.clock = msg.clock;
                this.lastPlayback = msg.lastPlayback;
                this.guestAssetCache?.updateManifest(msg.manifest);
                this.status = 'connected';
                this.startGuestClockSync();
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                this.emitState();
                if (this.welcomeWaiter) {
                    const w = this.welcomeWaiter;
                    this.welcomeWaiter = null;
                    w.resolve();
                }
                if (msg.lastPlayback && msg.lastPlayback.kind === 'run') {
                    this.bridge.onPlaybackCommand(msg.lastPlayback);
                }
                break;
            case 'peers':
                this.peers = msg.peers;
                this.emitState();
                break;
            case 'tree':
                this.fileTree = msg.fileTree;
                this.emitState();
                break;
            case 'manifest':
                this.guestAssetCache?.updateManifest(msg.manifest);
                break;
            case 'pong':
                this.clockFilter.recordSample(msg.t0, msg.t1, Date.now());
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                this.emitState();
                break;
            case 'clock':
                this.clock = msg.clock;
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                break;
            case 'playback':
                this.clock = msg.command.clock;
                this.lastPlayback = msg.command;
                this.bridge.onClockConfig(
                    toLocalClockConfig(this.clock, this.clockFilter.offsetMs),
                );
                this.bridge.onPlaybackCommand(msg.command);
                break;
            case 'cursor':
                this.applyPeerCursor(msg.peerId, msg.cursor);
                break;
            case 'fileSaved':
                this.docs?.markSaved(msg.filePath, msg.content);
                this.bridge.onFileSaved(msg.filePath, msg.content);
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
                if (dl) {
                    this.pendingAssets.delete(msg.reqId);
                    clearTimeout(dl.timer);
                    if (!msg.ok) {
                        dl.reject(
                            new Error(msg.error ?? 'Asset transfer failed'),
                        );
                    } else {
                        dl.chunks.sort((a, b) => a.offset - b.offset);
                        const total = dl.chunks.reduce(
                            (sum, c) => sum + c.data.byteLength,
                            0,
                        );
                        const combined = new Uint8Array(total);
                        for (const c of dl.chunks) {
                            combined.set(c.data, c.offset);
                        }
                        dl.resolve(combined);
                    }
                }
                break;
            }
            case 'hostLeaving':
                this.lastError = 'Host ended the session';
                void this.leaveSession();
                break;
            default:
                break;
        }
    }

    private startGuestClockSync(): void {
        const sendPing = () => {
            if (!this.hostSocket) {
                return;
            }
            this.sendJson(this.hostSocket, {
                id: ++this.pingSeq,
                t0: Date.now(),
                type: 'ping',
            });
        };
        sendPing();
        setTimeout(sendPing, 120);
        setTimeout(sendPing, 350);
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
        }
        this.pingTimer = setInterval(sendPing, CLOCK_PING_INTERVAL_MS);
    }

    private applyPeerCursor(
        peerId: string,
        cursor: RemoteCursorState | null,
    ): void {
        let changed = false;
        this.peers = this.peers.map((p) => {
            if (p.id !== peerId) {
                return p;
            }
            changed = true;
            return {
                ...p,
                activeFile: cursor?.filePath,
                cursor: cursor ?? undefined,
            };
        });
        if (changed) {
            this.emitState();
        }
    }

    private sendRpcToHost(method: string, params: unknown): Promise<unknown> {
        if (!this.hostSocket || this.role !== 'guest') {
            return Promise.reject(new Error('Not connected to session host'));
        }
        const reqId = randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingRpcs.delete(reqId);
                reject(new Error(`Session RPC "${method}" timed out`));
            }, RPC_TIMEOUT_MS);
            this.pendingRpcs.set(reqId, { reject, resolve, timer });
            this.sendJson(this.hostSocket!, {
                method,
                params,
                reqId,
                type: 'rpcReq',
            });
        });
    }

    private fetchAssetBlobFromHost(sha256: string): Promise<Uint8Array> {
        if (!this.hostSocket || this.role !== 'guest') {
            return Promise.reject(new Error('Not connected to session host'));
        }
        const reqId = randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingAssets.delete(reqId);
                reject(new Error(`Timed out downloading asset ${sha256}`));
            }, ASSET_TIMEOUT_MS);
            this.pendingAssets.set(reqId, {
                chunks: [],
                reject,
                resolve,
                timer,
            });
            this.sendJson(this.hostSocket!, {
                reqId,
                sha256,
                type: 'assetReq',
            });
        });
    }

    private broadcastPeers(): void {
        this.broadcastJson({ peers: this.peers, type: 'peers' });
    }

    private broadcastJson(msg: ControlMessage): void {
        this.broadcastRaw(encodeJsonFrame(msg));
    }

    private broadcastRaw(buf: Buffer): void {
        for (const guest of this.guests.values()) {
            this.safeWrite(guest.socket, buf);
        }
    }

    private sendJson(socket: Duplex, msg: ControlMessage): void {
        this.safeWrite(socket, encodeJsonFrame(msg));
    }

    private safeWrite(socket: Duplex, data: Buffer): void {
        if (!socket.destroyed) {
            socket.write(data);
        }
    }
}
