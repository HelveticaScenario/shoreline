import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import Hyperswarm from 'hyperswarm';
import type { QueuedTrigger, SessionClockConfig } from '@modular/core';
import type { CodeStyle } from '@shoreline/lang';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { extractPatchTempoMeta } from '../../shared/sessionAst';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    HostSessionOptions,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionClockState,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPeer,
    SessionPlaybackCommand,
    SessionRole,
    SessionSnapshot,
    SessionStatus,
    SessionYjsUpdateEvent,
} from '../../shared/sessionTypes';
import { isIgnoredName } from '../workspaceTree';
import { GuestAssetCache, HostAssetStore, MAX_ASSET_BYTES } from './assetStore';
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
import { normalizeLf, WorkspaceDocStore } from './workspaceDoc';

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
    /** Read a workspace file for editor/Yjs display (stripping any version stamp). */
    readFileForEditor?: (absPath: string) => Promise<string>;
    /** Write a workspace file from editor/Yjs content (adding any version stamp). */
    writeFileFromEditor?: (absPath: string, content: string) => Promise<void>;
    /** Delete/trash a workspace path safely. */
    trashPath?: (absPath: string) => Promise<void>;
    onStateChange: (snapshot: SessionSnapshot) => void;
    /** Called only when workspace root or file tree actually changes. */
    onWorkspaceTreeChanged?: () => void;
    /** Opaque Yjs update emitted by remote peers or Host semantic control commits. */
    onYjsUpdate: (event: SessionYjsUpdateEvent) => void;
    onPlaybackCommand: (command: SessionPlaybackCommand) => void;
    onClockConfig: (config: SessionClockConfig | null) => void;
    onFileSaved: (filePath: string, content: string) => void;
    onPathRenamed?: (event: SessionPathRenamedEvent) => void;
    onPathDeleted?: (event: SessionPathDeletedEvent) => void;
}

type ControlMessage =
    | { type: 'hello'; name: string; t0: number }
    | {
          type: 'welcome';
          assignedPeerId: string;
          assignedColor: string;
          hostId: string;
          hostName: string;
          t0: number;
          t1: number;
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
    | { type: 'playback'; command: SessionPlaybackCommand }
    | { type: 'cursor'; peerId: string; cursor: RemoteCursorState | null }
    | { type: 'renamePeer'; name: string }
    | { type: 'fileSaved'; filePath: string; content: string }
    | { type: 'pathRenamed'; oldPath: string; newPath: string }
    | { type: 'pathDeleted'; path: string }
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
    /** Workspace-relative paths this guest has opened and subscribed to. */
    openFiles: Set<string>;
}

interface PendingRpc {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

interface PendingAssetDownload {
    maxBytes: number;
    receivedBytes: number;
    chunks: Uint8Array[];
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

/** Normalize a workspace-relative path to POSIX format without leading slash or hidden segments. */
export function normalizeRelativePath(relPath: string): string {
    const posix = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const normalized = path.posix.normalize(posix);
    if (
        normalized === '.' ||
        normalized === '' ||
        normalized.startsWith('..') ||
        path.posix.isAbsolute(normalized) ||
        /^[a-zA-Z]:/.test(normalized)
    ) {
        throw new Error(`Invalid workspace-relative path: ${relPath}`);
    }
    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '..' || isIgnoredName(seg))) {
        throw new Error(`Disallowed workspace path: ${relPath}`);
    }
    return normalized;
}

/**
 * Resolve `relPath` inside `workspaceRoot` and verify via `realpathSync` that
 * existing ancestor symlinks cannot escape the workspace root.
 */
function resolveInsideWorkspace(
    workspaceRoot: string,
    relPath: string,
): string {
    const normalized = normalizeRelativePath(relPath);
    const rootReal = fs.realpathSync(path.resolve(workspaceRoot));
    const full = path.resolve(rootReal, normalized);
    if (full !== rootReal && !full.startsWith(rootReal + path.sep)) {
        throw new Error(`Path escapes workspace: ${relPath}`);
    }
    // Walk up to the deepest existing ancestor and verify its realpath stays inside rootReal.
    let probe = full;
    while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) {
            break;
        }
        probe = parent;
    }
    if (fs.existsSync(probe)) {
        const probeReal = fs.realpathSync(probe);
        if (
            probeReal !== rootReal &&
            !probeReal.startsWith(rootReal + path.sep)
        ) {
            throw new Error(`Symlink escapes workspace: ${relPath}`);
        }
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

function isObjectRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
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

    /** Monotonic counter invalidated on every leave/host/join to cancel stale async setup. */
    private sessionGen = 0;

    private swarm: Hyperswarm | null = null;
    private hostSocket: Duplex | null = null;
    private readonly guests = new Map<string, ConnectedGuest>();
    private peers: SessionPeer[] = [];
    private fileTree: FileTreeEntry[] = [];
    private hostWorkspaceRoot: string | null = null;

    private hostAssetStore: HostAssetStore | null = null;
    private guestAssetCache: GuestAssetCache | null = null;
    private docs: WorkspaceDocStore | null = null;

    /** Deduplicate concurrent openFile/hostLoadFile calls per path. */
    private readonly inFlightOpens = new Map<
        string,
        Promise<{ content: string; savedContent: string; state: Uint8Array }>
    >();
    /** Buffer Yjs updates that arrive on a Guest while `openFile(path)` is in flight. */
    private readonly pendingGuestUpdates = new Map<string, Uint8Array[]>();

    private clock: SessionClockState = defaultClock();
    private readonly clockFilter = new ClockSyncFilter();
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private readonly burstPingTimers = new Set<ReturnType<typeof setTimeout>>();
    private readonly pingPerfStart = new Map<number, number>();
    private helloPerfStart = 0;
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

    /** Coalescing state for serialized Host workspace refreshes. */
    private refreshInFlight = false;
    private refreshDirty = false;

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

    /** Encode full Yjs state for a file so the renderer's `Y.Doc` can hydrate cleanly. */
    getDocState(relativePath: string): Uint8Array | null {
        return (
            this.docs?.encodeState(normalizeRelativePath(relativePath)) ?? null
        );
    }

    private emitState(treeChanged = false): void {
        this.bridge.onStateChange(this.getSnapshot());
        if (treeChanged) {
            this.bridge.onWorkspaceTreeChanged?.();
        }
    }

    private createDocStore(): WorkspaceDocStore {
        return new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update) => {
                const frame = encodeYjsFrame(filePath, update);
                if (this.role === 'host') {
                    this.broadcastYjsToSubscribers(filePath, frame);
                } else if (this.hostSocket) {
                    this.safeWrite(this.hostSocket, frame);
                }
            },
            onRendererUpdate: (filePath, update) => {
                this.bridge.onYjsUpdate({ filePath, update });
            },
        });
    }

    private createSwarm(): Hyperswarm {
        const bootstrap = parseBootstrapEnv();
        const swarm = bootstrap
            ? new Hyperswarm({ bootstrap })
            : new Hyperswarm();
        swarm.on('error', (err) => {
            console.warn('[session] swarm error:', err);
        });
        return swarm;
    }

    async hostSession(options: HostSessionOptions): Promise<SessionSnapshot> {
        await this.leaveSession();
        const gen = ++this.sessionGen;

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
        // Seed any open dirty Host buffers BEFORE announcing on the swarm so
        // early-joining guests never read stale disk text for an edited file.
        if (options.initialBuffers) {
            for (const buf of options.initialBuffers) {
                try {
                    const norm = normalizeRelativePath(buf.path);
                    this.docs.ensureDoc(norm, buf.content);
                    this.docs.markSaved(norm, buf.savedContent);
                } catch {
                    // Skip paths outside the workspace.
                }
            }
        }

        const tree = await this.bridge.listWorkspaceTree(workspaceRoot);
        if (this.sessionGen !== gen) {
            throw new Error('Session cancelled');
        }
        this.fileTree = tree;
        this.hostAssetStore = new HostAssetStore(workspaceRoot);
        // Hash workspace assets concurrently in the background while Hyperswarm
        // bootstraps and announces so large sample/video folders don't delay
        // room creation; any already-connected guests get a manifest update once
        // hashing finishes.
        void this.hostAssetStore
            .rebuildManifest(this.fileTree)
            .then((manifest) => {
                if (this.sessionGen === gen && this.role === 'host') {
                    this.broadcastJson({ manifest, type: 'manifest' });
                }
            })
            .catch(() => {});

        this.emitState(true);

        const swarm = this.createSwarm();
        this.swarm = swarm;

        swarm.on('connection', (socket: Duplex) => {
            this.handleHostConnection(socket);
        });

        const discovery = swarm.join(topic, { client: false, server: true });
        await discovery.flushed();
        if (this.sessionGen !== gen) {
            await swarm.destroy().catch(() => {});
            throw new Error('Session cancelled');
        }

        this.status = 'connected';
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.emitState(true);
        return this.getSnapshot();
    }

    async joinSession(options: JoinSessionOptions): Promise<SessionSnapshot> {
        await this.leaveSession();
        const gen = ++this.sessionGen;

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
            if (this.sessionGen !== gen || this.hostSocket) {
                socket.destroy();
                return;
            }
            this.handleGuestConnection(socket);
        });

        swarm.join(topic, { client: true, server: false });
        void swarm.flush();

        try {
            await connectedPromise;
            if (this.sessionGen !== gen) {
                throw new Error('Session cancelled');
            }
        } catch (err) {
            await this.leaveSession();
            this.lastError = err instanceof Error ? err.message : String(err);
            this.emitState();
            throw err;
        }

        return this.getSnapshot();
    }

    async leaveSession(): Promise<void> {
        this.sessionGen++;
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        for (const t of this.burstPingTimers) {
            clearTimeout(t);
        }
        this.burstPingTimers.clear();
        this.pingPerfStart.clear();

        if (this.role === 'host' && this.guests.size > 0) {
            const goodbye = encodeJsonFrame({ type: 'hostLeaving' });
            for (const guest of this.guests.values()) {
                if (!guest.socket.destroyed && !guest.socket.writableEnded) {
                    guest.socket.end(goodbye);
                }
            }
            // Brief yield so kernel buffers can flush `hostLeaving` before teardown.
            await new Promise((r) => setTimeout(r, 30));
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
        this.inFlightOpens.clear();
        this.pendingGuestUpdates.clear();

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
            this.emitState(true);
        }
    }

    /** Synchronous best-effort cleanup for `app.on('will-quit')`. */
    cleanupSyncOnQuit(): void {
        this.guestAssetCache?.cleanupSessionMirrorSync();
    }

    // -------------------------------------------------------------------------
    // Public Workspace, Editing, Playback, Asset, and Control APIs
    // -------------------------------------------------------------------------

    /**
     * Open a workspace-relative file in the session, ensuring its Yjs doc is
     * hydrated and returning its live content, saved content, and encoded Yjs state.
     */
    async openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs) {
            throw new Error('No active session');
        }
        if (this.role === 'host') {
            return this.hostLoadFile(normalized);
        }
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

        const buffered: Uint8Array[] = [];
        this.pendingGuestUpdates.set(normalized, buffered);

        const task = (async () => {
            const res = (await this.sendRpcToHost('openFile', {
                path: normalized,
            })) as {
                stateBase64: string;
                savedContent: string;
            };
            if (!this.docs) {
                throw new Error('Session closed');
            }
            const initial = Buffer.from(res.stateBase64, 'base64');
            this.docs.applyRemoteUpdate(
                normalized,
                new Uint8Array(initial),
                true,
            );
            this.docs.markSaved(normalized, res.savedContent);
            // Replay any live Yjs updates that arrived while `openFile` was in flight.
            const queued = this.pendingGuestUpdates.get(normalized) ?? [];
            this.pendingGuestUpdates.delete(normalized);
            for (const u of queued) {
                this.docs.applyRemoteUpdate(normalized, u);
            }
            const content =
                this.docs.getContent(normalized) ?? res.savedContent;
            const state = this.docs.encodeState(normalized) ?? new Uint8Array();
            return { content, savedContent: res.savedContent, state };
        })().finally(() => {
            this.inFlightOpens.delete(normalized);
            this.pendingGuestUpdates.delete(normalized);
        });

        this.inFlightOpens.set(normalized, task);
        return task;
    }

    /** Seed a file the Host already had open locally (including dirty text). */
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

    /** Apply a native Yjs CRDT update produced by the local renderer's Monaco editor. */
    applyLocalYjsUpdate(relativePath: string, update: Uint8Array): void {
        if (!this.docs || !this.isConnected()) {
            return;
        }
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs.has(normalized)) {
            return;
        }
        this.docs.applyLocalRendererUpdate(normalized, update);
    }

    /** Mirror an external Host disk edit into the open Yjs doc so peers stay synced. */
    syncHostFileFromDisk(relativePath: string, diskContent: string): void {
        if (this.role !== 'host' || !this.docs) {
            return;
        }
        try {
            const normalized = normalizeRelativePath(relativePath);
            this.docs.syncFromDisk(normalized, diskContent);
        } catch {
            // Ignore paths outside workspace or ignored names.
        }
    }

    updateDisplayName(rawName: string): void {
        if (!this.isConnected() || !this.selfId) {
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
        if (this.role === 'host') {
            this.hostName = clean;
            this.broadcastPeers();
            this.emitState();
        } else if (this.hostSocket) {
            this.sendJson(this.hostSocket, { name: clean, type: 'renamePeer' });
            this.emitState();
        }
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        if (!this.isConnected() || !this.selfId) {
            return;
        }
        let normalizedCursor: RemoteCursorState | null = null;
        if (cursor) {
            try {
                normalizedCursor = {
                    ...cursor,
                    filePath: normalizeRelativePath(cursor.filePath),
                };
            } catch {
                normalizedCursor = null;
            }
        }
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

    /** Create or overwrite a file (used for Save As / untitled save / TraceTool outputs). */
    async writeFileContent(
        relativePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        if (this.role === 'host') {
            return this.hostWriteFileContent(normalized, content);
        }
        return (await this.sendRpcToHost('writeFile', {
            content,
            path: normalized,
        })) as { path: string; savedContent: string };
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
            (sha256, maxBytes) => this.fetchAssetBlobFromHost(sha256, maxBytes),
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
        return this.guestAssetCache.ensureAsset(entry, (sha256, maxBytes) =>
            this.fetchAssetBlobFromHost(sha256, maxBytes),
        );
    }

    /** Refresh tree and asset manifest when Host's local disk watcher fires (coalesced). */
    async refreshHostWorkspace(): Promise<void> {
        if (
            this.role !== 'host' ||
            !this.hostWorkspaceRoot ||
            !this.hostAssetStore
        ) {
            return;
        }
        if (this.refreshInFlight) {
            this.refreshDirty = true;
            return;
        }
        this.refreshInFlight = true;
        try {
            do {
                this.refreshDirty = false;
                const root = this.hostWorkspaceRoot;
                const store = this.hostAssetStore;
                if (!root || !store || this.role !== 'host') {
                    break;
                }
                const tree = await this.bridge.listWorkspaceTree(root);
                const manifest = await store.rebuildManifest(tree);
                if (this.role !== 'host') {
                    break;
                }
                this.fileTree = tree;
                this.broadcastJson({ fileTree: this.fileTree, type: 'tree' });
                this.broadcastJson({ manifest, type: 'manifest' });
                this.emitState(true);
            } while (this.refreshDirty);
        } finally {
            this.refreshInFlight = false;
        }
    }

    // -------------------------------------------------------------------------
    // Host-Side Operations
    // -------------------------------------------------------------------------

    private async readDiskForEditor(absPath: string): Promise<string> {
        const raw = this.bridge.readFileForEditor
            ? await this.bridge.readFileForEditor(absPath)
            : await fsp.readFile(absPath, 'utf8');
        return normalizeLf(raw);
    }

    private async writeDiskFromEditor(
        absPath: string,
        content: string,
    ): Promise<void> {
        await fsp.mkdir(path.dirname(absPath), { recursive: true });
        if (this.bridge.writeFileFromEditor) {
            await this.bridge.writeFileFromEditor(absPath, content);
        } else {
            await fsp.writeFile(absPath, content, 'utf8');
        }
    }

    private async hostLoadFile(
        normalizedPath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const existing = this.docs.getContent(normalizedPath);
        const existingState = this.docs.encodeState(normalizedPath);
        if (existing !== null && existingState !== null) {
            return {
                content: existing,
                savedContent:
                    this.docs.getSavedContent(normalizedPath) ?? existing,
                state: existingState,
            };
        }
        const inFlight = this.inFlightOpens.get(normalizedPath);
        if (inFlight) {
            return inFlight;
        }
        const task = (async () => {
            const absPath = resolveInsideWorkspace(
                this.hostWorkspaceRoot!,
                normalizedPath,
            );
            const diskContent = await this.readDiskForEditor(absPath);
            this.docs!.ensureDoc(normalizedPath, diskContent);
            this.docs!.markSaved(normalizedPath, diskContent);
            const state = this.docs!.encodeState(normalizedPath)!;
            return { content: diskContent, savedContent: diskContent, state };
        })().finally(() => {
            this.inFlightOpens.delete(normalizedPath);
        });
        this.inFlightOpens.set(normalizedPath, task);
        return task;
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
        await this.writeDiskFromEditor(absPath, content);
        this.docs.markSaved(normalizedPath, content);
        this.bridge.onFileSaved(normalizedPath, content);
        this.broadcastJson({
            content,
            filePath: normalizedPath,
            type: 'fileSaved',
        });
        return { savedContent: content };
    }

    private async hostWriteFileContent(
        normalizedPath: string,
        rawContent: string,
    ): Promise<{ path: string; savedContent: string }> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const content = normalizeLf(rawContent);
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        const existedOnDisk = fs.existsSync(absPath);
        await this.writeDiskFromEditor(absPath, content);
        if (this.docs.has(normalizedPath)) {
            this.docs.syncFromDisk(normalizedPath, content);
        } else {
            this.docs.ensureDoc(normalizedPath, content);
            this.docs.markSaved(normalizedPath, content);
        }
        this.bridge.onFileSaved(normalizedPath, content);
        this.broadcastJson({
            content,
            filePath: normalizedPath,
            type: 'fileSaved',
        });
        if (!existedOnDisk) {
            await this.refreshHostWorkspace();
        }
        return { path: normalizedPath, savedContent: content };
    }

    private async hostCreateFile(
        normalizedPath: string,
        rawContent: string,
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
        const content = normalizeLf(rawContent);
        await this.writeDiskFromEditor(absPath, content);
        this.docs.ensureDoc(normalizedPath, content);
        this.docs.markSaved(normalizedPath, content);
        await this.refreshHostWorkspace();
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
        if (fs.existsSync(absNew)) {
            const oldStat = await fsp.stat(absOld);
            const newStat = await fsp.stat(absNew);
            if (oldStat.ino !== newStat.ino) {
                throw new Error(`Destination already exists: ${newNorm}`);
            }
        }
        await fsp.mkdir(path.dirname(absNew), { recursive: true });
        await fsp.rename(absOld, absNew);
        this.docs.rename(oldNorm, newNorm);
        // Remap guest subscriptions for the renamed file or folder.
        const prefix = `${oldNorm}/`;
        for (const guest of this.guests.values()) {
            const nextOpen = new Set<string>();
            for (const p of guest.openFiles) {
                if (p === oldNorm) {
                    nextOpen.add(newNorm);
                } else if (p.startsWith(prefix)) {
                    nextOpen.add(`${newNorm}/${p.slice(prefix.length)}`);
                } else {
                    nextOpen.add(p);
                }
            }
            guest.openFiles = nextOpen;
        }
        this.bridge.onPathRenamed?.({ newPath: newNorm, oldPath: oldNorm });
        this.broadcastJson({
            newPath: newNorm,
            oldPath: oldNorm,
            type: 'pathRenamed',
        });
        await this.refreshHostWorkspace();
    }

    private async hostDeletePath(normalizedPath: string): Promise<void> {
        if (!this.hostWorkspaceRoot || !this.docs) {
            throw new Error('Host workspace not active');
        }
        const absPath = resolveInsideWorkspace(
            this.hostWorkspaceRoot,
            normalizedPath,
        );
        if (this.bridge.trashPath) {
            await this.bridge.trashPath(absPath);
        } else {
            await fsp.rm(absPath, { force: true, recursive: true });
        }
        this.docs.delete(normalizedPath);
        const prefix = `${normalizedPath}/`;
        for (const guest of this.guests.values()) {
            for (const p of [...guest.openFiles]) {
                if (p === normalizedPath || p.startsWith(prefix)) {
                    guest.openFiles.delete(p);
                }
            }
        }
        this.bridge.onPathDeleted?.({ path: normalizedPath });
        this.broadcastJson({ path: normalizedPath, type: 'pathDeleted' });
        await this.refreshHostWorkspace();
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
            if (
                computed.result.applied &&
                computed.edits &&
                computed.edits.length > 0
            ) {
                this.docs.applyHostAtomicEdits(
                    intent.bufferPath,
                    computed.edits,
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

        const parsedMeta = extractPatchTempoMeta(source);
        const nextTempo =
            tempoMeta?.tempo ?? parsedMeta.tempo ?? this.clock.tempo;
        const nextNum =
            tempoMeta?.numerator ??
            parsedMeta.numerator ??
            this.clock.numerator;
        const nextDen =
            tempoMeta?.denominator ??
            parsedMeta.denominator ??
            this.clock.denominator;

        let atBar: number | undefined;
        if (!this.clock.playing) {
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
            if (trigger === 'NextBar') {
                atBar = Math.ceil(currentBar + 0.15);
            } else if (trigger === 'NextBeat') {
                const beatStep = 1 / Math.max(1, this.clock.numerator);
                atBar = Math.ceil((currentBar + 0.08) / beatStep) * beatStep;
            }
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
                try {
                    if (frame.tag === TAG_JSON) {
                        if (!isObjectRecord(frame.json)) {
                            continue;
                        }
                        const msg = frame.json as ControlMessage;
                        if (msg.type === 'hello' && peerId === null) {
                            // Host authoritatively assigns peerId so guests cannot
                            // spoof or clobber another peer (or the Host).
                            peerId = randomUUID();
                            const color =
                                PEER_COLORS[
                                    this.colorCounter++ % PEER_COLORS.length
                                ];
                            const rawName =
                                typeof msg.name === 'string'
                                    ? msg.name.trim().slice(0, 48)
                                    : '';
                            const peer: SessionPeer = {
                                color,
                                id: peerId,
                                name: rawName || 'Guest',
                                role: 'guest',
                            };
                            this.guests.set(peer.id, {
                                decoder,
                                openFiles: new Set(),
                                peer,
                                socket,
                            });
                            this.peers = [...this.peers, peer];
                            this.sendJson(socket, {
                                assignedColor: color,
                                assignedPeerId: peer.id,
                                clock: this.clock,
                                fileTree: this.fileTree,
                                hostId: this.selfId ?? 'host',
                                hostName: this.selfName,
                                lastPlayback: this.lastPlayback,
                                manifest:
                                    this.hostAssetStore?.getManifest() ?? [],
                                peers: this.peers,
                                t0:
                                    typeof msg.t0 === 'number'
                                        ? msg.t0
                                        : Date.now(),
                                t1: Date.now(),
                                type: 'welcome',
                            });
                            this.broadcastPeers();
                            this.emitState();
                        } else if (peerId) {
                            void this.handleHostMessage(peerId, socket, msg);
                        }
                    } else if (frame.tag === TAG_YJS && peerId) {
                        const normalized = normalizeRelativePath(
                            frame.filePath,
                        );
                        // Reject Yjs updates for files not yet loaded on Host.
                        if (!this.docs?.has(normalized)) {
                            continue;
                        }
                        const sender = this.guests.get(peerId);
                        sender?.openFiles.add(normalized);
                        this.docs.applyRemoteUpdate(normalized, frame.update);
                        const raw = encodeYjsFrame(normalized, frame.update);
                        this.broadcastYjsToSubscribers(normalized, raw, peerId);
                    }
                } catch {
                    // Ignore malformed individual frame without crashing main.
                }
            }
        });

        const cleanup = () => {
            if (!peerId) {
                return;
            }
            const active = this.guests.get(peerId);
            if (active && active.socket === socket) {
                this.guests.delete(peerId);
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
                if (typeof msg.id === 'number' && typeof msg.t0 === 'number') {
                    this.sendJson(socket, {
                        id: msg.id,
                        t0: msg.t0,
                        t1: Date.now(),
                        type: 'pong',
                    });
                }
                break;
            case 'renamePeer': {
                if (typeof msg.name !== 'string') {
                    break;
                }
                const clean = msg.name.trim().slice(0, 48);
                if (!clean) {
                    break;
                }
                const guest = this.guests.get(peerId);
                if (guest) {
                    guest.peer = { ...guest.peer, name: clean };
                }
                this.peers = this.peers.map((p) =>
                    p.id === peerId ? { ...p, name: clean } : p,
                );
                this.broadcastPeers();
                this.emitState();
                break;
            }
            case 'cursor': {
                let sanitized: RemoteCursorState | null = null;
                if (
                    msg.cursor &&
                    typeof msg.cursor.filePath === 'string' &&
                    Number.isFinite(msg.cursor.lineNumber) &&
                    Number.isFinite(msg.cursor.column)
                ) {
                    try {
                        sanitized = {
                            ...msg.cursor,
                            filePath: normalizeRelativePath(
                                msg.cursor.filePath,
                            ),
                        };
                    } catch {
                        sanitized = null;
                    }
                }
                this.applyPeerCursor(peerId, sanitized);
                for (const [id, guest] of this.guests) {
                    if (id !== peerId) {
                        this.sendJson(guest.socket, {
                            cursor: sanitized,
                            peerId,
                            type: 'cursor',
                        });
                    }
                }
                break;
            }
            case 'assetReq':
                if (
                    typeof msg.reqId === 'string' &&
                    typeof msg.sha256 === 'string'
                ) {
                    await this.streamAssetToGuest(
                        socket,
                        msg.reqId,
                        msg.sha256,
                    );
                }
                break;
            case 'rpcReq':
                if (
                    typeof msg.reqId === 'string' &&
                    typeof msg.method === 'string'
                ) {
                    await this.handleHostRpc(
                        peerId,
                        socket,
                        msg.reqId,
                        msg.method,
                        msg.params,
                    );
                }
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
                if (socket.destroyed || socket.writableEnded) {
                    return;
                }
                const frame = encodeAssetChunkFrame(
                    reqId,
                    chunk.offset,
                    chunk.data,
                );
                const ok = socket.write(frame);
                if (!ok) {
                    await new Promise<void>((resolve) => {
                        const done = () => {
                            socket.off('drain', done);
                            socket.off('close', done);
                            socket.off('error', done);
                            resolve();
                        };
                        socket.once('drain', done);
                        socket.once('close', done);
                        socket.once('error', done);
                    });
                }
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
            const p = isObjectRecord(params) ? params : {};
            switch (method) {
                case 'openFile': {
                    const normalized = normalizeRelativePath(String(p.path));
                    const loaded = await this.hostLoadFile(normalized);
                    this.guests.get(peerId)?.openFiles.add(normalized);
                    result = {
                        savedContent: loaded.savedContent,
                        stateBase64: Buffer.from(loaded.state).toString(
                            'base64',
                        ),
                    };
                    break;
                }
                case 'saveFile':
                    result = await this.hostSaveFile(
                        normalizeRelativePath(String(p.path)),
                    );
                    break;
                case 'writeFile':
                    result = await this.hostWriteFileContent(
                        normalizeRelativePath(String(p.path)),
                        typeof p.content === 'string' ? p.content : '',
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
                try {
                    if (frame.tag === TAG_JSON) {
                        if (!isObjectRecord(frame.json)) {
                            continue;
                        }
                        this.handleGuestMessage(frame.json as ControlMessage);
                    } else if (frame.tag === TAG_YJS) {
                        const normalized = normalizeRelativePath(
                            frame.filePath,
                        );
                        // Buffer updates while `openFile` is in flight; drop updates for
                        // files the Guest has never opened so we never create a poisoned doc.
                        const pending =
                            this.pendingGuestUpdates.get(normalized);
                        if (pending) {
                            pending.push(frame.update);
                        } else if (this.docs?.has(normalized)) {
                            this.docs.applyRemoteUpdate(
                                normalized,
                                frame.update,
                            );
                        }
                    } else if (frame.tag === TAG_ASSET_CHUNK) {
                        const dl = this.pendingAssets.get(frame.reqId);
                        if (dl) {
                            const nextTotal =
                                dl.receivedBytes + frame.data.byteLength;
                            if (
                                frame.offset !== dl.receivedBytes ||
                                nextTotal > dl.maxBytes
                            ) {
                                this.pendingAssets.delete(frame.reqId);
                                clearTimeout(dl.timer);
                                dl.reject(
                                    new Error(
                                        `Invalid asset chunk offset/size (${frame.offset}, +${frame.data.byteLength})`,
                                    ),
                                );
                            } else {
                                dl.chunks.push(frame.data);
                                dl.receivedBytes = nextTotal;
                            }
                        }
                    }
                } catch {
                    // Ignore malformed individual frame without crashing main.
                }
            }
        });

        const onDisconnect = () => {
            if (this.hostSocket !== socket) {
                return;
            }
            this.hostSocket = null;
            if (this.status === 'connected') {
                this.lastError = 'Host disconnected';
                void this.leaveSession();
            }
        };
        socket.on('close', onDisconnect);
        socket.on('error', onDisconnect);

        this.helloPerfStart = performance.now();
        this.sendJson(socket, {
            name: this.selfName,
            t0: Date.now(),
            type: 'hello',
        });
    }

    private handleGuestMessage(msg: ControlMessage): void {
        switch (msg.type) {
            case 'welcome':
                this.selfId = msg.assignedPeerId;
                this.hostName = msg.hostName;
                this.selfColor = msg.assignedColor;
                this.peers = msg.peers;
                this.fileTree = msg.fileTree;
                this.clock = msg.clock;
                this.lastPlayback = msg.lastPlayback;
                this.guestAssetCache?.updateManifest(msg.manifest);
                // Seed initial clock offset from the hello/welcome handshake
                // BEFORE installing `SessionClockConfig` and running late-join playback.
                this.clockFilter.recordSample(
                    msg.t0,
                    msg.t1,
                    Date.now(),
                    performance.now() - this.helloPerfStart,
                );
                this.status = 'connected';
                this.startGuestClockSync();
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
                this.guestAssetCache?.updateManifest(msg.manifest);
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
                this.emitState();
                break;
            }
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
            case 'pathRenamed':
                this.docs?.rename(msg.oldPath, msg.newPath);
                this.bridge.onPathRenamed?.({
                    newPath: msg.newPath,
                    oldPath: msg.oldPath,
                });
                break;
            case 'pathDeleted':
                this.docs?.delete(msg.path);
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
                if (dl) {
                    this.pendingAssets.delete(msg.reqId);
                    clearTimeout(dl.timer);
                    if (!msg.ok) {
                        dl.reject(
                            new Error(msg.error ?? 'Asset transfer failed'),
                        );
                    } else {
                        const combined = new Uint8Array(dl.receivedBytes);
                        let pos = 0;
                        for (const chunk of dl.chunks) {
                            combined.set(chunk, pos);
                            pos += chunk.byteLength;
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
            const id = ++this.pingSeq;
            this.pingPerfStart.set(id, performance.now());
            if (this.pingPerfStart.size > 32) {
                const oldest = this.pingPerfStart.keys().next().value;
                if (oldest !== undefined) {
                    this.pingPerfStart.delete(oldest);
                }
            }
            this.sendJson(this.hostSocket, {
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

    private fetchAssetBlobFromHost(
        sha256: string,
        maxBytes = MAX_ASSET_BYTES,
    ): Promise<Uint8Array> {
        if (!this.hostSocket || this.role !== 'guest') {
            return Promise.reject(new Error('Not connected to session host'));
        }
        const reqId = randomUUID();
        const capped = Math.min(MAX_ASSET_BYTES, Math.max(maxBytes, 0));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingAssets.delete(reqId);
                reject(new Error(`Timed out downloading asset ${sha256}`));
            }, ASSET_TIMEOUT_MS);
            this.pendingAssets.set(reqId, {
                chunks: [],
                maxBytes: capped,
                receivedBytes: 0,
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

    private broadcastYjsToSubscribers(
        filePath: string,
        frame: Buffer,
        excludePeerId?: string,
    ): void {
        for (const [id, guest] of this.guests) {
            if (id !== excludePeerId && guest.openFiles.has(filePath)) {
                this.safeWrite(guest.socket, frame);
            }
        }
    }

    private broadcastPeers(): void {
        this.broadcastJson({ peers: this.peers, type: 'peers' });
    }

    private broadcastJson(msg: ControlMessage): void {
        const buf = encodeJsonFrame(msg);
        for (const guest of this.guests.values()) {
            this.safeWrite(guest.socket, buf);
        }
    }

    private sendJson(socket: Duplex, msg: ControlMessage): void {
        this.safeWrite(socket, encodeJsonFrame(msg));
    }

    private safeWrite(socket: Duplex, data: Buffer): void {
        if (!socket.destroyed && !socket.writableEnded) {
            socket.write(data);
        }
    }
}
