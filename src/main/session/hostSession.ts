import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import type { Duplex } from 'node:stream';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { extractPatchTempoMeta } from '../../shared/sessionAst';
import { normalizeLf } from '../../shared/sessionPaths';
import type {
    ControlCommitResult,
    HostSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionClockState,
    SessionPeer,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionStatus,
} from '../../shared/sessionTypes';
import { HostAssetStore } from './assetStore';
import { barAtHostMs, toLocalClockConfig } from './clockSync';
import { computeSemanticControlCommit } from './controlCommit';
import {
    createFileAtomic,
    deleteWorkspacePath,
    normalizeRelativePath,
    readDiskForEditor,
    renameWorkspacePath,
    resolveInsideWorkspace,
    writeDiskFromEditor,
} from './hostWorkspaceFs';
import {
    attachSessionChannels,
    RpcControlCommitHeaderSchema,
    RpcCreateFileParamSchema,
    RpcPathParamSchema,
    RpcPlaybackRunParamSchema,
    RpcRenamePathParamSchema,
    RpcWriteFileParamSchema,
    type ControlMessage,
    type SessionChannels,
} from './protocol';
import {
    generateRoomCode,
    normalizeRoomCode,
    topicFromRoomCode,
} from './roomCode';
import type { SessionHostBridge } from './sessionTypesInternal';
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

const HELLO_TIMEOUT_MS = 10_000;
const PLAY_START_LEAD_MS = 220;
const MAX_CONCURRENT_ASSET_STREAMS_PER_GUEST = 4;

interface ConnectedGuest {
    channels: SessionChannels;
    peer: SessionPeer;
    openFiles: Set<string>;
    activeAssetStreams: Map<string, AbortController>;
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

/** Convert a wall-clock lead time in ms to bars at the given tempo and time signature. */
function msToBars(
    ms: number,
    tempo: number,
    numerator: number,
    denominator: number,
): number {
    const quartersPerBar =
        (Math.max(1, numerator) * 4) / Math.max(1, denominator);
    return (ms * tempo) / (60_000 * quartersPerBar);
}

/**
 * Host role implementation for a live multiplayer session.
 * Owns the authoritative workspace filesystem, Yjs docs, semantic control
 * commit queue, asset indexer, and shared session clock.
 */
export class HostSession {
    readonly role = 'host' as const;
    private readonly abortController = new AbortController();
    private status: SessionStatus = 'connecting';
    private readonly roomCode: string;
    private readonly selfId: string = randomUUID();
    private selfName: string;
    private readonly selfColor = PEER_COLORS[0];
    private readonly workspaceRoot: string;

    private swarm: Hyperswarm | null = null;
    private readonly guests = new Map<string, ConnectedGuest>();
    private readonly pendingSockets = new Set<Duplex>();
    private peers: SessionPeer[] = [];
    private fileTree: FileTreeEntry[] = [];

    private readonly assetStore: HostAssetStore;
    private readonly docs: WorkspaceDocStore;
    private readonly inFlightOpens = new Map<
        string,
        Promise<{ content: string; savedContent: string; state: Uint8Array }>
    >();

    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private colorCounter = 1;

    /** Strict FIFO serialization queue for semantic control commits. */
    private controlCommitQueue: Promise<unknown> = Promise.resolve();
    /**
     * Tracks `.track(...)` calls already removed by a prior mixer reset commit
     * (keyed by `${bufferPath}\0${trackKey}`) so subsequent mixer intents
     * originating before the next patch run know `fromTrack` is now `false`.
     */
    private readonly droppedTracks = new Set<string>();

    private refreshInFlight = false;
    private refreshDirty = false;
    private disposed = false;

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly createSwarm: () => Hyperswarm,
        workspaceRoot: string,
        options: HostSessionOptions,
    ) {
        this.workspaceRoot = workspaceRoot;
        this.roomCode = options.roomCode
            ? normalizeRoomCode(options.roomCode)
            : generateRoomCode();
        this.selfName = options.displayName.trim().slice(0, 48) || 'Host';
        this.peers = [
            {
                color: this.selfColor,
                id: this.selfId,
                name: this.selfName,
                role: 'host',
            },
        ];
        this.assetStore = new HostAssetStore(workspaceRoot);
        this.docs = new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update, excludePeerId) => {
                const payload = this.docs.encodeUpdateWire(update);
                this.broadcastYjsToSubscribers(
                    filePath,
                    payload,
                    excludePeerId,
                );
            },
            onRendererUpdate: (filePath, update) => {
                this.bridge.onYjsUpdate({ filePath, update });
            },
        });

        // Seed any open dirty Host buffers BEFORE announcing on the swarm.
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
    }

    getSnapshot(): SessionSnapshot {
        return {
            clockOffsetMs: 0,
            fileTree: this.fileTree,
            hostName: this.selfName,
            peers: this.peers.map((p) => ({ ...p })),
            role: 'host',
            roomCode: this.roomCode,
            selfId: this.selfId,
            selfName: this.selfName,
            status: this.status,
            workspaceRoot: this.workspaceRoot,
        };
    }

    isConnected(): boolean {
        return this.status === 'connected' && !this.disposed;
    }

    getWorkspaceRoot(): string {
        return this.workspaceRoot;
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
        const tree = await this.bridge.listWorkspaceTree(this.workspaceRoot);
        if (this.abortController.signal.aborted) {
            throw new Error('Session cancelled');
        }
        this.fileTree = tree;

        // Hash workspace assets in the background while Hyperswarm announces so
        // large sample folders don't delay room creation.
        void this.assetStore
            .rebuildManifest(this.fileTree)
            .then((manifest) => {
                if (!this.disposed) {
                    this.broadcastControl({ manifest, type: 'manifest' });
                }
            })
            .catch(() => {});

        this.emitState(true);

        const swarm = this.createSwarm();
        this.swarm = swarm;
        swarm.on('connection', (socket: Duplex) => {
            this.handleConnection(socket);
        });

        const discovery = swarm.join(topic, { client: false, server: true });
        await discovery.flushed();
        if (this.abortController.signal.aborted) {
            await swarm.destroy().catch(() => {});
            throw new Error('Session cancelled');
        }

        this.status = 'connected';
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.emitState(true);
        return this.getSnapshot();
    }

    async dispose(): Promise<void> {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.abortController.abort();

        if (this.guests.size > 0) {
            for (const guest of this.guests.values()) {
                for (const ac of guest.activeAssetStreams.values()) {
                    ac.abort();
                }
                guest.activeAssetStreams.clear();
                guest.channels.sendControl({ type: 'hostLeaving' });
                if (
                    !guest.channels.socket.destroyed &&
                    !guest.channels.socket.writableEnded
                ) {
                    guest.channels.socket.end();
                }
            }
            // Brief yield so kernel buffers can flush `hostLeaving` before teardown.
            await new Promise((r) => setTimeout(r, 30));
        }

        for (const guest of this.guests.values()) {
            guest.channels.socket.destroy();
        }
        this.guests.clear();
        for (const sock of this.pendingSockets) {
            sock.destroy();
        }
        this.pendingSockets.clear();
        this.inFlightOpens.clear();

        const oldSwarm = this.swarm;
        this.swarm = null;
        if (oldSwarm) {
            await oldSwarm.destroy().catch(() => {});
        }

        this.docs.dispose();
        this.status = 'disconnected';
    }

    // -------------------------------------------------------------------------
    // Public APIs
    // -------------------------------------------------------------------------

    async openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        return this.loadFile(normalizeRelativePath(relativePath));
    }

    closeFile(_relativePath: string): void {
        // Host retains docs while any guest or local buffer may still need them;
        // unused docs are cleaned up on delete or session teardown.
    }

    seedHostBuffer(
        relativePath: string,
        content: string,
        savedContent: string,
    ): void {
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs.has(normalized)) {
            this.docs.ensureDoc(normalized, content);
            this.docs.markSaved(normalized, savedContent);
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

    syncHostFileFromDisk(relativePath: string, diskContent: string): void {
        try {
            const normalized = normalizeRelativePath(relativePath);
            this.docs.syncFromDisk(normalized, diskContent);
        } catch {
            // Ignore paths outside workspace or ignored names.
        }
    }

    updateDisplayName(rawName: string): void {
        if (!this.isConnected()) {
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
        this.broadcastPeers();
        this.emitState();
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        if (!this.isConnected()) {
            return;
        }
        const normalized = this.sanitizeCursor(cursor);
        this.updatePeerActiveFile(this.selfId, normalized?.filePath);
        this.bridge.onCursor?.({ cursor: normalized, peerId: this.selfId });
        this.broadcastControlBestEffort({
            cursor: normalized,
            peerId: this.selfId,
            type: 'cursor',
        });
    }

    async saveFile(relativePath: string): Promise<{ savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const loaded = await this.loadFile(normalized);
        const content = this.docs.getContent(normalized) ?? loaded.content;
        const absPath = resolveInsideWorkspace(this.workspaceRoot, normalized);
        await writeDiskFromEditor(absPath, content, this.bridge);
        this.docs.markSaved(normalized, content);
        this.bridge.onFileSaved(normalized, content);
        this.broadcastControl({
            content,
            filePath: normalized,
            type: 'fileSaved',
        });
        return { savedContent: content };
    }

    async writeFileContent(
        relativePath: string,
        rawContent: string,
    ): Promise<{ path: string; savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const content = normalizeLf(rawContent);
        const absPath = resolveInsideWorkspace(this.workspaceRoot, normalized);
        const existedOnDisk = fs.existsSync(absPath);
        await writeDiskFromEditor(absPath, content, this.bridge);
        if (this.docs.has(normalized)) {
            this.docs.syncFromDisk(normalized, content);
        } else {
            this.docs.ensureDoc(normalized, content);
            this.docs.markSaved(normalized, content);
        }
        this.bridge.onFileSaved(normalized, content);
        this.broadcastControl({
            content,
            filePath: normalized,
            type: 'fileSaved',
        });
        if (!existedOnDisk) {
            await this.refreshWorkspace();
        }
        return { path: normalized, savedContent: content };
    }

    async createFile(
        relativePath: string,
        rawContent = '',
    ): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const absPath = resolveInsideWorkspace(this.workspaceRoot, normalized);
        const content = normalizeLf(rawContent);
        try {
            await createFileAtomic(absPath, content, this.bridge);
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
                throw new Error(`File already exists: ${normalized}`, {
                    cause: err,
                });
            }
            throw err;
        }
        this.docs.ensureDoc(normalized, content);
        this.docs.markSaved(normalized, content);
        await this.refreshWorkspace();
        return { path: normalized };
    }

    async createFolder(relativePath: string): Promise<{ path: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const absPath = resolveInsideWorkspace(this.workspaceRoot, normalized);
        await fsp.mkdir(absPath, { recursive: true });
        await this.refreshWorkspace();
        return { path: normalized };
    }

    async renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        const oldNorm = normalizeRelativePath(oldPath);
        const newNorm = normalizeRelativePath(newPath);
        const absOld = resolveInsideWorkspace(this.workspaceRoot, oldNorm);
        const absNew = resolveInsideWorkspace(this.workspaceRoot, newNorm);
        await renameWorkspacePath(absOld, absNew);
        this.docs.rename(oldNorm, newNorm);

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
        this.broadcastControl({
            newPath: newNorm,
            oldPath: oldNorm,
            type: 'pathRenamed',
        });
        await this.refreshWorkspace();
        return { newPath: newNorm, oldPath: oldNorm };
    }

    async deletePath(relativePath: string): Promise<void> {
        const normalized = normalizeRelativePath(relativePath);
        const absPath = resolveInsideWorkspace(this.workspaceRoot, normalized);
        await deleteWorkspacePath(absPath, this.bridge);
        this.docs.delete(normalized);
        const prefix = `${normalized}/`;
        for (const guest of this.guests.values()) {
            for (const p of [...guest.openFiles]) {
                if (p === normalized || p.startsWith(prefix)) {
                    guest.openFiles.delete(p);
                }
            }
        }
        this.bridge.onPathDeleted?.({ path: normalized });
        this.broadcastControl({ path: normalized, type: 'pathDeleted' });
        await this.refreshWorkspace();
    }

    /**
     * Strictly serialize every semantic control commit on the Host.
     * Resolves Yjs RelativePositions against the freshest doc state before
     * applying minimal atomic edits.
     */
    commitControlIntent(
        intent: SemanticControlIntent,
    ): Promise<ControlCommitResult> {
        const normalized: SemanticControlIntent = {
            ...intent,
            bufferPath: normalizeRelativePath(intent.bufferPath),
        };
        const task = this.controlCommitQueue.then(async () => {
            if (this.disposed) {
                return {
                    applied: false,
                    reason: 'missing',
                } satisfies ControlCommitResult;
            }
            let currentSource = this.docs.getContent(normalized.bufferPath);
            if (currentSource === null) {
                const loaded = await this.loadFile(normalized.bufferPath);
                currentSource =
                    this.docs.getContent(normalized.bufferPath) ??
                    loaded.content;
            }

            let resolvedAnchor: number | undefined;
            if (
                (normalized.kind === 'eq' ||
                    normalized.kind === 'keyframes' ||
                    normalized.kind === 'scope') &&
                normalized.anchorRelPos
            ) {
                const resolved = this.docs.resolveRelativePosition(
                    normalized.bufferPath,
                    normalized.anchorRelPos,
                );
                if (resolved !== null) {
                    resolvedAnchor = resolved;
                }
            }

            let fromTrackOverride: boolean | undefined;
            let trackKeyForDrop: string | undefined;
            if (normalized.kind === 'mixer' && !normalized.main) {
                trackKeyForDrop = `${normalized.bufferPath}\0${normalized.trackKey}`;
                if (this.droppedTracks.has(trackKeyForDrop)) {
                    fromTrackOverride = false;
                }
            }

            const computed = computeSemanticControlCommit(
                currentSource,
                normalized,
                {
                    fromTrackOverride,
                    resolvedAnchor,
                    style: this.bridge.getCodeStyle(),
                },
            );
            if (
                computed.result.applied &&
                computed.edits &&
                computed.edits.length > 0
            ) {
                this.docs.applyHostAtomicEdits(
                    normalized.bufferPath,
                    computed.edits,
                );
                if (trackKeyForDrop) {
                    if (computed.result.dropsTrack) {
                        this.droppedTracks.add(trackKeyForDrop);
                    } else {
                        this.droppedTracks.delete(trackKeyForDrop);
                    }
                }
            }
            return computed.result;
        });
        this.controlCommitQueue = task.catch(() => {});
        return task;
    }

    async requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        senderId = this.selfId,
    ): Promise<SessionPlaybackCommand> {
        const normalized = normalizeRelativePath(bufferPath);
        let source = this.docs.getContent(normalized);
        if (source === null) {
            const loaded = await this.loadFile(normalized);
            source = this.docs.getContent(normalized) ?? loaded.content;
        }
        // Clear dropped-track overrides for this buffer now that a fresh run will re-evaluate tracks.
        const dropPrefix = `${normalized}\0`;
        for (const key of [...this.droppedTracks]) {
            if (key.startsWith(dropPrefix)) {
                this.droppedTracks.delete(key);
            }
        }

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
            const leadBars = msToBars(
                PLAY_START_LEAD_MS,
                this.clock.tempo,
                this.clock.numerator,
                this.clock.denominator,
            );
            if (trigger === 'NextBar') {
                atBar = Math.ceil(currentBar + leadBars);
            } else if (trigger === 'NextBeat') {
                const beatStep = 1 / Math.max(1, this.clock.numerator);
                atBar =
                    Math.ceil((currentBar + leadBars) / beatStep) * beatStep;
            }
        }

        const command: SessionPlaybackCommand = {
            atBar,
            bufferPath: normalized,
            clock: { ...this.clock },
            kind: 'run',
            senderId,
            seq: ++this.playbackSeq,
            source,
            trigger,
        };
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastControl({ command, type: 'playback' });
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    requestPlaybackStop(senderId = this.selfId): SessionPlaybackCommand {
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
        this.broadcastControl({ command, type: 'playback' });
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    async refreshWorkspace(): Promise<void> {
        if (this.disposed) {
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
                if (this.disposed) {
                    break;
                }
                const tree = await this.bridge.listWorkspaceTree(
                    this.workspaceRoot,
                );
                const manifest = await this.assetStore.rebuildManifest(tree);
                if (this.disposed) {
                    break;
                }
                this.fileTree = tree;
                this.broadcastControl({
                    fileTree: this.fileTree,
                    type: 'tree',
                });
                this.broadcastControl({ manifest, type: 'manifest' });
                this.emitState(true);
            } while (this.refreshDirty);
        } finally {
            this.refreshInFlight = false;
        }
    }

    // -------------------------------------------------------------------------
    // Internals & Peer Connections
    // -------------------------------------------------------------------------

    private async loadFile(
        normalizedPath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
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
                this.workspaceRoot,
                normalizedPath,
            );
            const diskContent = await readDiskForEditor(absPath, this.bridge);
            this.docs.ensureDoc(normalizedPath, diskContent);
            this.docs.markSaved(normalizedPath, diskContent);
            const state = this.docs.encodeState(normalizedPath)!;
            return { content: diskContent, savedContent: diskContent, state };
        })().finally(() => {
            this.inFlightOpens.delete(normalizedPath);
        });
        this.inFlightOpens.set(normalizedPath, task);
        return task;
    }

    private handleConnection(socket: Duplex): void {
        if (this.disposed) {
            socket.destroy();
            return;
        }
        this.pendingSockets.add(socket);
        let peerId: string | null = null;
        let helloTimer: ReturnType<typeof setTimeout> | null = setTimeout(
            () => {
                if (peerId === null && !socket.destroyed) {
                    socket.destroy();
                }
            },
            HELLO_TIMEOUT_MS,
        );

        const clearHelloTimer = () => {
            if (helloTimer) {
                clearTimeout(helloTimer);
                helloTimer = null;
            }
        };

        const channels = attachSessionChannels(socket, {
            onClose: () => {
                clearHelloTimer();
                this.pendingSockets.delete(socket);
                if (!peerId) {
                    return;
                }
                const active = this.guests.get(peerId);
                if (active && active.channels.socket === socket) {
                    for (const ac of active.activeAssetStreams.values()) {
                        ac.abort();
                    }
                    active.activeAssetStreams.clear();
                    this.guests.delete(peerId);
                    this.peers = this.peers.filter((p) => p.id !== peerId);
                    this.bridge.onCursor?.({ cursor: null, peerId });
                    this.broadcastControlBestEffort({
                        cursor: null,
                        peerId,
                        type: 'cursor',
                    });
                    this.broadcastPeers();
                    this.emitState();
                }
            },
            onControl: (msg) => {
                if (msg.type === 'hello' && peerId === null) {
                    clearHelloTimer();
                    this.pendingSockets.delete(socket);
                    peerId = randomUUID();
                    const color =
                        PEER_COLORS[this.colorCounter++ % PEER_COLORS.length];
                    const cleanName = msg.name.trim().slice(0, 48) || 'Guest';
                    const peer: SessionPeer = {
                        color,
                        id: peerId,
                        name: cleanName,
                        role: 'guest',
                    };
                    this.guests.set(peer.id, {
                        activeAssetStreams: new Map(),
                        channels,
                        openFiles: new Set(),
                        peer,
                    });
                    this.peers = [...this.peers, peer];
                    channels.sendControl({
                        assignedColor: color,
                        assignedPeerId: peer.id,
                        clock: this.clock,
                        fileTree: this.fileTree,
                        hostId: this.selfId,
                        hostName: this.selfName,
                        lastPlayback: this.lastPlayback,
                        manifest: this.assetStore.getManifest(),
                        manifestReady: this.assetStore.isReady(),
                        peers: this.peers,
                        t0: msg.t0,
                        t1: Date.now(),
                        type: 'welcome',
                    });
                    this.broadcastPeers();
                    this.emitState();
                } else if (peerId) {
                    void this.handleGuestMessage(peerId, msg);
                }
            },
            onYjs: (msg) => {
                if (!peerId) {
                    return;
                }
                let normalized: string;
                try {
                    normalized = normalizeRelativePath(msg.filePath);
                } catch {
                    return;
                }
                if (!this.docs.has(normalized)) {
                    return;
                }
                const guest = this.guests.get(peerId);
                if (!guest) {
                    return;
                }
                guest.openFiles.add(normalized);
                const result = this.docs.handleSyncMessage(
                    normalized,
                    msg.payload,
                    peerId,
                );
                if (result?.reply) {
                    guest.channels.sendYjs({
                        filePath: normalized,
                        payload: result.reply,
                    });
                }
            },
        });
    }

    private async handleGuestMessage(
        peerId: string,
        msg: ControlMessage,
    ): Promise<void> {
        const guest = this.guests.get(peerId);
        if (!guest) {
            return;
        }
        switch (msg.type) {
            case 'ping':
                guest.channels.sendControl({
                    id: msg.id,
                    t0: msg.t0,
                    t1: Date.now(),
                    type: 'pong',
                });
                break;
            case 'renamePeer': {
                const clean = msg.name.trim().slice(0, 48);
                if (!clean || clean === guest.peer.name) {
                    break;
                }
                guest.peer = { ...guest.peer, name: clean };
                this.peers = this.peers.map((p) =>
                    p.id === peerId ? { ...p, name: clean } : p,
                );
                this.broadcastPeers();
                this.emitState();
                break;
            }
            case 'cursor': {
                const sanitized = this.sanitizeCursor(msg.cursor);
                this.updatePeerActiveFile(peerId, sanitized?.filePath);
                this.bridge.onCursor?.({ cursor: sanitized, peerId });
                for (const [id, other] of this.guests) {
                    if (id !== peerId) {
                        other.channels.sendControlBestEffort({
                            cursor: sanitized,
                            peerId,
                            type: 'cursor',
                        });
                    }
                }
                break;
            }
            case 'assetReq':
                void this.streamAssetToGuest(guest, msg.reqId, msg.sha256);
                break;
            case 'assetCancel': {
                const ac = guest.activeAssetStreams.get(msg.reqId);
                if (ac) {
                    ac.abort();
                    guest.activeAssetStreams.delete(msg.reqId);
                }
                break;
            }
            case 'rpcReq':
                await this.handleGuestRpc(
                    peerId,
                    guest,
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
        guest: ConnectedGuest,
        reqId: string,
        sha256: string,
    ): Promise<void> {
        if (
            guest.activeAssetStreams.size >=
            MAX_CONCURRENT_ASSET_STREAMS_PER_GUEST
        ) {
            guest.channels.sendControl({
                error: 'Too many concurrent asset downloads',
                ok: false,
                reqId,
                type: 'assetEnd',
            });
            return;
        }
        const ac = new AbortController();
        guest.activeAssetStreams.set(reqId, ac);
        try {
            // If manifest hashing is still finishing for a freshly hosted room, wait once.
            if (!this.assetStore.resolvePathByHash(sha256)) {
                await this.assetStore.waitReady();
            }
            for await (const chunk of this.assetStore.readChunks(
                sha256,
                ac.signal,
            )) {
                if (
                    ac.signal.aborted ||
                    this.disposed ||
                    guest.channels.socket.destroyed
                ) {
                    return;
                }
                const drained = guest.channels.sendAssetChunk({
                    data: chunk.data,
                    offset: chunk.offset,
                    reqId,
                });
                if (!drained) {
                    const ok = await guest.channels.waitForDrain(ac.signal);
                    if (!ok) {
                        return;
                    }
                }
            }
            if (!ac.signal.aborted) {
                guest.channels.sendControl({
                    ok: true,
                    reqId,
                    type: 'assetEnd',
                });
            }
        } catch (err) {
            if (!ac.signal.aborted) {
                guest.channels.sendControl({
                    error: err instanceof Error ? err.message : String(err),
                    ok: false,
                    reqId,
                    type: 'assetEnd',
                });
            }
        } finally {
            guest.activeAssetStreams.delete(reqId);
        }
    }

    private async handleGuestRpc(
        peerId: string,
        guest: ConnectedGuest,
        reqId: string,
        method: string,
        params: unknown,
    ): Promise<void> {
        try {
            let result: unknown;
            switch (method) {
                case 'openFile': {
                    const { path: rawPath } = RpcPathParamSchema.parse(params);
                    const normalized = normalizeRelativePath(rawPath);
                    const loaded = await this.loadFile(normalized);
                    // Subscribe BEFORE sending SyncStep2/SyncStep1 in the same turn,
                    // then send rpcRes on the same ordered Protomux stream.
                    guest.openFiles.add(normalized);
                    const step2 = this.docs.encodeSyncStep2(normalized);
                    const step1 = this.docs.encodeSyncStep1(normalized);
                    if (step2) {
                        guest.channels.sendYjs({
                            filePath: normalized,
                            payload: step2,
                        });
                    }
                    if (step1) {
                        guest.channels.sendYjs({
                            filePath: normalized,
                            payload: step1,
                        });
                    }
                    result = { savedContent: loaded.savedContent };
                    break;
                }
                case 'closeFile': {
                    const { path: rawPath } = RpcPathParamSchema.parse(params);
                    guest.openFiles.delete(normalizeRelativePath(rawPath));
                    result = { ok: true };
                    break;
                }
                case 'saveFile': {
                    const { path: rawPath } = RpcPathParamSchema.parse(params);
                    result = await this.saveFile(rawPath);
                    break;
                }
                case 'writeFile': {
                    const { path: rawPath, content } =
                        RpcWriteFileParamSchema.parse(params);
                    const normalized = normalizeRelativePath(rawPath);
                    result = await this.writeFileContent(normalized, content);
                    // Subscribe and sync the newly written file to the requesting guest.
                    guest.openFiles.add(normalized);
                    const step2 = this.docs.encodeSyncStep2(normalized);
                    if (step2) {
                        guest.channels.sendYjs({
                            filePath: normalized,
                            payload: step2,
                        });
                    }
                    break;
                }
                case 'createFile': {
                    const { path: rawPath, content } =
                        RpcCreateFileParamSchema.parse(params);
                    result = await this.createFile(rawPath, content);
                    break;
                }
                case 'createFolder': {
                    const { path: rawPath } = RpcPathParamSchema.parse(params);
                    result = await this.createFolder(rawPath);
                    break;
                }
                case 'renamePath': {
                    const { oldPath, newPath } =
                        RpcRenamePathParamSchema.parse(params);
                    result = await this.renamePath(oldPath, newPath);
                    break;
                }
                case 'deletePath': {
                    const { path: rawPath } = RpcPathParamSchema.parse(params);
                    await this.deletePath(rawPath);
                    result = { ok: true };
                    break;
                }
                case 'controlCommit': {
                    RpcControlCommitHeaderSchema.parse(params);
                    result = await this.commitControlIntent(
                        params as SemanticControlIntent,
                    );
                    break;
                }
                case 'playbackRun': {
                    const { bufferPath, trigger, tempoMeta } =
                        RpcPlaybackRunParamSchema.parse(params);
                    result = await this.requestPlaybackRun(
                        bufferPath,
                        trigger as QueuedTrigger,
                        tempoMeta,
                        peerId,
                    );
                    break;
                }
                case 'playbackStop':
                    result = this.requestPlaybackStop(peerId);
                    break;
                case 'waitManifest': {
                    const manifest = await this.assetStore.waitReady();
                    result = { manifest };
                    break;
                }
                default:
                    throw new Error(`Unknown RPC method: ${method}`);
            }
            guest.channels.sendControl({
                ok: true,
                reqId,
                result,
                type: 'rpcRes',
            });
        } catch (err) {
            guest.channels.sendControl({
                error: err instanceof Error ? err.message : String(err),
                ok: false,
                reqId,
                type: 'rpcRes',
            });
        }
    }

    private sanitizeCursor(
        cursor: RemoteCursorState | null,
    ): RemoteCursorState | null {
        if (!cursor) {
            return null;
        }
        try {
            return {
                ...cursor,
                filePath: normalizeRelativePath(cursor.filePath),
            };
        } catch {
            return null;
        }
    }

    private updatePeerActiveFile(
        peerId: string,
        activeFile: string | undefined,
    ): void {
        const current = this.peers.find((p) => p.id === peerId);
        if (!current || current.activeFile === activeFile) {
            return;
        }
        this.peers = this.peers.map((p) =>
            p.id === peerId ? { ...p, activeFile } : p,
        );
        this.broadcastPeers();
        this.emitState();
    }

    private broadcastYjsToSubscribers(
        filePath: string,
        payload: Uint8Array,
        excludePeerId?: string,
    ): void {
        for (const [id, guest] of this.guests) {
            if (id !== excludePeerId && guest.openFiles.has(filePath)) {
                guest.channels.sendYjs({ filePath, payload });
            }
        }
    }

    private broadcastPeers(): void {
        this.broadcastControl({ peers: this.peers, type: 'peers' });
    }

    private broadcastControl(msg: ControlMessage): void {
        for (const guest of this.guests.values()) {
            guest.channels.sendControl(msg);
        }
    }

    private broadcastControlBestEffort(msg: ControlMessage): void {
        for (const guest of this.guests.values()) {
            guest.channels.sendControlBestEffort(msg);
        }
    }
}
