import type { Duplex } from 'node:stream';
import {
    belongsToSlot,
    buildPatchDocumentTree,
    parseShoreline,
} from '@shoreline/lang';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import {
    controlLockIdForApplyEvent,
    controlLockIdForCommitIntent,
} from '../../shared/controlLockIds';
import { controlApplyEventToIntent } from '../../shared/liveControlSlotSync';
import { isSessionUntitledPath, normalizeLf } from '../../shared/sessionPaths';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    HostSessionOptions,
    PlaybackRunScope,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionStatus,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import { findReferencedManifestEntriesFromList } from './assetHelpers';
import { sanitizeCursor } from './clockSync';
import { HostAssetBarrier } from './hostAssetBarrier';
import { HostAssetStore } from './hostAssetStore';
import { HostClaimStore } from './hostClaims';
import { HostControlLockStore } from './hostControlLocks';
import { HostControlCommitQueue } from './hostControlQueue';
import { HostFacetTracker } from './hostFacetTracker';
import { HostFileStore } from './hostFileStore';
import { HostPeerRegistry } from './hostPeers';
import {
    HostPlaybackController,
    matchesOrUnder,
    remapPath,
} from './hostPlayback';
import {
    handleGuestControlMessage,
    handleGuestYjsSync,
    registerHostRpcResponders,
    sanitizeControlApplyEvent,
    type HostRpcTarget,
} from './hostRpc';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    generateRoomCode,
    normalizeRoomCode,
    topicFromRoomCode,
} from './roomCode';
import type { SessionHostBridge } from './sessionTypesInternal';
import { WorkspaceDocStore } from './workspaceDoc';

/**
 * Host role implementation for a live multiplayer session.
 * Coordinates workspace files, Yjs docs, semantic control commits, asset
 * indexing, guest admission, and the shared session clock.
 */
export class HostSession implements HostRpcTarget {
    readonly role = 'host' as const;
    private readonly abortController = new AbortController();
    private status: SessionStatus = 'connecting';
    private readonly roomCode: string;
    private readonly workspaceRoot: string;

    private swarm: Hyperswarm | null = null;
    private fileTree: FileTreeEntry[] = [];
    private openEditors: string[] = [];
    private openEditorsRev = 0;
    private hostActiveEditor: string | null = null;
    private playbackRequestGen = 0;
    private activeHostPrepareAc: AbortController | null = null;

    private readonly assetStore: HostAssetStore;
    private readonly assetBarrier: HostAssetBarrier;
    readonly docs: WorkspaceDocStore;
    private readonly files: HostFileStore;
    readonly peerRegistry: HostPeerRegistry;
    private readonly playback: HostPlaybackController;
    private readonly claims = new HostClaimStore();
    private readonly controlLocks = new HostControlLockStore();
    private controlLockPruneTimer: ReturnType<typeof setInterval> | null = null;
    private readonly facetTracker: HostFacetTracker;
    private readonly controlQueue: HostControlCommitQueue;

    private disposed = false;
    private disposePromise: Promise<void> | null = null;

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly createSwarm: () => Hyperswarm,
        workspaceRoot: string,
        options: HostSessionOptions,
    ) {
        this.workspaceRoot = workspaceRoot;
        this.facetTracker = new HostFacetTracker(() =>
            this.bridge.getSchemas?.(),
        );
        this.roomCode = options.roomCode
            ? normalizeRoomCode(options.roomCode)
            : generateRoomCode();
        this.assetStore = new HostAssetStore(workspaceRoot);
        this.assetBarrier = new HostAssetBarrier((state) => {
            this.peerRegistry.broadcastControl({ state, type: 'assetSync' });
            this.emitState();
        });
        this.docs = new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update, excludePeerId) => {
                const payload = this.docs.encodeUpdateWire(update);
                this.peerRegistry.broadcastYjsToSubscribers(
                    filePath,
                    payload,
                    excludePeerId,
                );
            },
            onRendererUpdate: (filePath, update) => {
                this.bridge.onYjsUpdate({ filePath, update });
            },
            onTextMutated: (mutation) => {
                if (
                    this.disposed ||
                    !this.playback.isPlayingBuffer(mutation.filePath)
                ) {
                    return;
                }
                const authorPeerId =
                    mutation.authorKind === 'local-renderer'
                        ? this.peerRegistry.selfId
                        : (mutation.authorPeerId ?? null);
                const committed = this.playback.getCommittedSlotSources(
                    mutation.filePath,
                );
                if (
                    this.facetTracker.handleMutation(
                        mutation,
                        authorPeerId,
                        committed,
                        this.claims,
                    )
                ) {
                    this.broadcastClaims();
                }
            },
        });
        this.playback = new HostPlaybackController(bridge, (command) => {
            this.peerRegistry.broadcastControl({ command, type: 'playback' });
        });
        this.files = new HostFileStore({
            bridge,
            docs: this.docs,
            isDisposed: () => this.disposed,
            onFileSaved: (filePath, content) =>
                this.peerRegistry.broadcastControl({
                    content,
                    filePath,
                    type: 'fileSaved',
                }),
            onPathDeleted: (normalized) => {
                const wasPlayingDeleted =
                    this.playback.isPlayingBuffer(normalized) ||
                    (this.playback.getActiveBufferPath() !== null &&
                        matchesOrUnder(
                            this.playback.getActiveBufferPath()!,
                            normalized,
                        ));
                this.peerRegistry.deletePaths(normalized);
                if (wasPlayingDeleted) {
                    this.requestPlaybackStop(this.peerRegistry.selfId);
                } else {
                    this.playback.deletePath(normalized);
                    this.facetTracker.deletePath(normalized);
                }
                this.controlQueue.deletePaths(normalized);
                const prevEditorsLen = this.openEditors.length;
                this.openEditors = this.openEditors.filter(
                    (p) => !matchesOrUnder(p, normalized),
                );
                if (
                    this.hostActiveEditor &&
                    matchesOrUnder(this.hostActiveEditor, normalized)
                ) {
                    this.hostActiveEditor = this.openEditors[0] ?? null;
                }
                if (this.claims.deletePath(normalized)) {
                    this.broadcastClaims();
                }
                if (this.controlLocks.deletePath(normalized)) {
                    this.broadcastControlLocks();
                }
                if (this.openEditors.length !== prevEditorsLen) {
                    this.broadcastOpenEditors();
                }
                this.peerRegistry.broadcastControl({
                    path: normalized,
                    type: 'pathDeleted',
                });
            },
            onPathRenamed: (oldNorm, newNorm) => {
                this.peerRegistry.remapPaths(oldNorm, newNorm);
                this.playback.remapPath(oldNorm, newNorm);
                this.facetTracker.remapPath(oldNorm, newNorm);
                this.controlQueue.remapPaths(oldNorm, newNorm);
                let editorsChanged = false;
                const nextEditors: string[] = [];
                for (const p of this.openEditors) {
                    const remapped = remapPath(p, oldNorm, newNorm);
                    if (remapped !== p) {
                        editorsChanged = true;
                    }
                    if (!nextEditors.includes(remapped)) {
                        nextEditors.push(remapped);
                    }
                }
                if (editorsChanged) {
                    this.openEditors = nextEditors;
                }
                if (this.hostActiveEditor) {
                    this.hostActiveEditor = remapPath(
                        this.hostActiveEditor,
                        oldNorm,
                        newNorm,
                    );
                }
                if (this.claims.remapPath(oldNorm, newNorm)) {
                    this.broadcastClaims();
                }
                if (this.controlLocks.remapPath(oldNorm, newNorm)) {
                    this.broadcastControlLocks();
                }
                if (editorsChanged) {
                    this.broadcastOpenEditors();
                }
                this.peerRegistry.broadcastControl({
                    newPath: newNorm,
                    oldPath: oldNorm,
                    type: 'pathRenamed',
                });
            },
            onWorkspaceRefreshed: (tree, manifest) => {
                this.fileTree = tree;
                this.peerRegistry.broadcastControl({
                    fileTree: this.fileTree,
                    type: 'tree',
                });
                this.peerRegistry.broadcastControl({
                    manifest,
                    type: 'manifest',
                });
                this.emitState(true);
            },
            rebuildAssetManifest: (tree) =>
                this.assetStore.rebuildManifest(tree),
            workspaceRoot,
        });
        this.controlQueue = new HostControlCommitQueue({
            docs: this.docs,
            getCodeStyle: () => this.bridge.getCodeStyle(),
            isDisposed: () => this.disposed,
            loadFile: (norm) => this.files.loadFile(norm),
            onBeforeApplyLiveControl: (intent, style, fromTrackOverride) => {
                this.playback.applyLiveControlToCommitted(
                    intent.bufferPath,
                    intent,
                    { fromTrackOverride, style },
                );
            },
        });
        this.peerRegistry = new HostPeerRegistry(
            options.displayName,
            this.assetStore,
            {
                emitState: () => this.emitState(),
                getWelcomeState: () => ({
                    activeEditor: this.hostActiveEditor,
                    claims: this.claims.getSnapshot(),
                    clock: this.playback.getClock(),
                    controlLocks: this.controlLocks.getSnapshot(),
                    fileTree: this.fileTree,
                    lastPlayback: this.playback.getLastPlayback(),
                    openEditors: [...this.openEditors],
                    openEditorsRev: this.openEditorsRev,
                }),
                isDisposed: () => this.disposed,
                onGuestAdmitted: (peerId, guest) =>
                    registerHostRpcResponders(this, peerId, guest),
                onGuestControl: (peerId, msg) =>
                    handleGuestControlMessage(this, peerId, msg),
                onGuestYjs: (peerId, guest, msg) => {
                    handleGuestYjsSync(this.docs, peerId, guest, msg);
                },
                onPeerDisconnected: (peerId) => {
                    this.bridge.onCursor?.({ cursor: null, peerId });
                    this.assetBarrier.handlePeerDisconnected(peerId);
                    this.facetTracker.onPeerDisconnected(peerId);
                    if (this.claims.releaseAllForPeer(peerId)) {
                        this.broadcastClaims();
                    }
                    if (this.controlLocks.releaseAllForPeer(peerId)) {
                        this.broadcastControlLocks();
                    }
                },
            },
        );
        this.files.seedInitialBuffers(options.initialBuffers);
        const seedPaths =
            options.initialOpenEditors ??
            options.initialBuffers?.map((b) => b.path) ??
            [];
        for (const rawPath of seedPaths) {
            try {
                const norm = normalizeRelativePath(rawPath);
                if (!this.openEditors.includes(norm)) {
                    this.openEditors.push(norm);
                }
            } catch {
                // Skip invalid or external paths.
            }
        }
        if (options.initialActiveEditor) {
            try {
                this.hostActiveEditor = normalizeRelativePath(
                    options.initialActiveEditor,
                );
            } catch {
                this.hostActiveEditor = this.openEditors[0] ?? null;
            }
        } else {
            this.hostActiveEditor = this.openEditors[0] ?? null;
        }
    }

    getSnapshot(): SessionSnapshot {
        return {
            assetSync: this.assetBarrier.getState(),
            claims: this.claims.getSnapshot(),
            clockOffsetMs: 0,
            controlLocks: this.controlLocks.getSnapshot(),
            fileTree: this.fileTree,
            hostActiveEditor: this.hostActiveEditor,
            hostName: this.peerRegistry.selfName,
            openEditors: [...this.openEditors],
            openEditorsRev: this.openEditorsRev,
            peers: this.peerRegistry.getPeersSnapshot(),
            pendingJoinRequests: this.peerRegistry.getPendingJoinRequests(),
            role: 'host',
            roomCode: this.roomCode,
            selfId: this.peerRegistry.selfId,
            selfName: this.peerRegistry.selfName,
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

        void this.assetStore
            .rebuildManifest(this.fileTree)
            .then((manifest) => {
                if (!this.disposed) {
                    this.peerRegistry.broadcastControl({
                        manifest,
                        type: 'manifest',
                    });
                }
            })
            .catch(() => {});

        this.emitState(true);

        const swarm = this.createSwarm();
        this.swarm = swarm;
        swarm.on('connection', (socket: Duplex) => {
            this.peerRegistry.handleConnection(socket);
        });

        const discovery = swarm.join(topic, { client: false, server: true });
        await discovery.flushed();
        if (this.abortController.signal.aborted) {
            await swarm.destroy().catch(() => {});
            throw new Error('Session cancelled');
        }

        this.status = 'connected';
        this.playback.publishInitialClock();
        this.emitState(true);
        return this.getSnapshot();
    }

    dispose(): Promise<void> {
        if (this.disposePromise) {
            return this.disposePromise;
        }
        this.disposed = true;
        this.abortController.abort();
        this.disposePromise = this.runDispose();
        return this.disposePromise;
    }

    private async runDispose(): Promise<void> {
        if (this.controlLockPruneTimer) {
            clearInterval(this.controlLockPruneTimer);
            this.controlLockPruneTimer = null;
        }
        this.controlLocks.clear();
        this.facetTracker.clearAll();
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.bridge.discardPreparedSessionPatch?.();
        this.assetBarrier.cancel();
        await this.peerRegistry.disposeAll();
        this.files.clearPendingOpens();

        const oldSwarm = this.swarm;
        this.swarm = null;
        if (oldSwarm) {
            await oldSwarm.destroy().catch(() => {});
        }

        this.docs.dispose();
        this.status = 'disconnected';
    }

    approveJoinRequest(requestId: string): boolean {
        return this.peerRegistry.approveJoinRequest(requestId);
    }

    denyJoinRequest(requestId: string, reason?: string): boolean {
        return this.peerRegistry.denyJoinRequest(requestId, reason);
    }

    openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        return this.files.loadFile(normalizeRelativePath(relativePath));
    }

    closeFile(_relativePath: string): void {
        // Host retains open docs while peers or local tabs may still edit them.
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
        this.peerRegistry.renameHost(rawName);
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        if (!this.isConnected()) {
            return;
        }
        const normalized = sanitizeCursor(cursor);
        if (normalized?.filePath) {
            this.hostActiveEditor = normalized.filePath;
        }
        this.peerRegistry.updatePeerActiveFile(
            this.peerRegistry.selfId,
            normalized?.filePath,
        );
        this.bridge.onCursor?.({
            cursor: normalized,
            peerId: this.peerRegistry.selfId,
        });
        this.peerRegistry.broadcastControlBestEffort({
            cursor: normalized,
            peerId: this.peerRegistry.selfId,
            type: 'cursor',
        });
    }

    sendLiveControl(event: SessionControlApplyEvent): void {
        if (!this.isConnected()) {
            return;
        }
        const sanitized = sanitizeControlApplyEvent(event);
        if (!sanitized) {
            return;
        }
        this.onControlApply(sanitized, this.peerRegistry.selfId);
    }

    setControlLock(
        bufferPath: string,
        controlId: string,
        locked: boolean,
        senderId = this.peerRegistry.selfId,
    ): void {
        if (!this.isConnected() || !controlId || controlId.length > 512) {
            return;
        }
        let normalized: string;
        try {
            normalized = normalizeRelativePath(bufferPath);
        } catch {
            return;
        }
        const changed = locked
            ? this.controlLocks.acquire(normalized, controlId, senderId).changed
            : this.controlLocks.release(normalized, controlId, senderId);
        if (changed) {
            this.broadcastControlLocks();
        }
        this.syncControlLockPruneTimer();
    }

    saveFile(relativePath: string): Promise<{ savedContent: string }> {
        return this.files.saveFile(relativePath);
    }

    writeFileContent(
        relativePath: string,
        rawContent: string,
    ): Promise<{ path: string; savedContent: string }> {
        return this.files.writeFileContent(relativePath, rawContent);
    }

    getOpenEditorsState(): { openEditors: string[]; openEditorsRev: number } {
        return {
            openEditors: [...this.openEditors],
            openEditorsRev: this.openEditorsRev,
        };
    }

    private broadcastOpenEditors(): void {
        this.openEditorsRev += 1;
        const openEditors = [...this.openEditors];
        this.peerRegistry.broadcastControl({
            openEditors,
            openEditorsRev: this.openEditorsRev,
            type: 'openEditors',
        });
        this.emitState();
    }

    async openSharedEditor(relativePath: string): Promise<void> {
        const normalized = normalizeRelativePath(relativePath);
        await this.files.loadFile(normalized);
        if (!this.openEditors.includes(normalized)) {
            this.openEditors = [...this.openEditors, normalized];
            this.broadcastOpenEditors();
        }
    }

    createUntitledBuffer(content: string): { path: string } {
        const used = new Set<number>();
        for (const p of this.openEditors) {
            const match = /^untitled:(\d+)$/i.exec(p);
            if (match) {
                used.add(Number(match[1]));
            }
        }
        let n = 1;
        while (used.has(n) || this.docs.has(`untitled:${n}`)) {
            n += 1;
        }
        const path = `untitled:${n}`;
        this.docs.ensureDoc(path, normalizeLf(content));
        this.openEditors = [...this.openEditors, path];
        this.broadcastOpenEditors();
        return { path };
    }

    closeSharedEditor(relativePath: string): void {
        const normalized = normalizeRelativePath(relativePath);
        if (!this.openEditors.includes(normalized)) {
            return;
        }
        this.openEditors = this.openEditors.filter((p) => p !== normalized);
        if (this.hostActiveEditor === normalized) {
            this.hostActiveEditor = this.openEditors[0] ?? null;
        }
        if (isSessionUntitledPath(normalized)) {
            const wasPlaying = this.playback.isPlayingBuffer(normalized);
            this.docs.delete(normalized);
            this.peerRegistry.deletePaths(normalized);
            if (wasPlaying) {
                this.requestPlaybackStop(this.peerRegistry.selfId);
            } else {
                this.playback.deletePath(normalized);
                this.facetTracker.deletePath(normalized);
            }
            this.controlQueue.deletePaths(normalized);
            if (this.claims.deletePath(normalized)) {
                this.broadcastClaims();
            }
            if (this.controlLocks.deletePath(normalized)) {
                this.broadcastControlLocks();
            }
        }
        this.broadcastOpenEditors();
    }

    promoteUntitled(
        untitledPath: string,
        filePath: string,
        rawContent: string,
    ): Promise<{ path: string; savedContent: string }> {
        return this.files.promoteUntitledToFile(
            untitledPath,
            filePath,
            rawContent,
        );
    }

    createFolder(relativePath: string): Promise<{ path: string }> {
        return this.files.createFolder(relativePath);
    }

    renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        return this.files.renamePath(oldPath, newPath);
    }

    deletePath(relativePath: string): Promise<void> {
        return this.files.deletePath(relativePath);
    }

    commitControlIntent(
        intent: SemanticControlIntent,
        senderId = this.peerRegistry.selfId,
    ): Promise<ControlCommitResult> {
        const lockId = controlLockIdForCommitIntent(intent);
        if (lockId) {
            try {
                const norm = normalizeRelativePath(intent.bufferPath);
                if (
                    this.controlLocks.isBlockedForPeer(norm, lockId, senderId)
                ) {
                    return Promise.resolve({
                        applied: false,
                        reason: 'locked',
                    });
                }
            } catch {
                // Let queue normalize/reject invalid path.
            }
        }
        return this.controlQueue.enqueue(intent, senderId);
    }

    claimSlot(
        bufferPath: string,
        slotId: string,
        mode: 'auto' | 'explicit' = 'explicit',
        takeover = true,
        senderId = this.peerRegistry.selfId,
    ): SlotClaimResult {
        const normalized = normalizeRelativePath(bufferPath);
        const result = this.claims.claim(
            normalized,
            slotId,
            senderId,
            mode,
            takeover,
        );
        if (result.ok && mode === 'explicit') {
            this.facetTracker.onClaimOverridden(
                normalized,
                slotId,
                this.docs.getContent(normalized),
                this.playback.getCommittedSlotSources(normalized),
                (rel) => this.docs.resolveRelativePosition(normalized, rel),
            );
        }
        if (result.changed) {
            this.broadcastClaims();
        }
        return { ok: result.ok, ownerPeerId: result.ownerPeerId };
    }

    releaseSlot(
        bufferPath: string,
        slotId: string,
        senderId = this.peerRegistry.selfId,
    ): boolean {
        const normalized = normalizeRelativePath(bufferPath);
        const changed = this.claims.release(normalized, slotId, senderId);
        if (changed) {
            this.facetTracker.onClaimOverridden(
                normalized,
                slotId,
                this.docs.getContent(normalized),
                this.playback.getCommittedSlotSources(normalized),
                (rel) => this.docs.resolveRelativePosition(normalized, rel),
            );
            this.broadcastClaims();
        }
        return changed;
    }

    private broadcastClaims(): void {
        const claims = this.claims.getSnapshot();
        this.peerRegistry.broadcastControl({ claims, type: 'claims' });
        this.emitState();
    }

    private broadcastControlLocks(): void {
        const controlLocks = this.controlLocks.getSnapshot();
        this.peerRegistry.broadcastControl({
            controlLocks,
            type: 'controlLocks',
        });
        this.emitState();
        this.syncControlLockPruneTimer();
    }

    private syncControlLockPruneTimer(): void {
        const hasLocks =
            Object.keys(this.controlLocks.getSnapshot()).length > 0;
        if (hasLocks && !this.controlLockPruneTimer && !this.disposed) {
            this.controlLockPruneTimer = setInterval(() => {
                if (this.controlLocks.pruneExpired()) {
                    this.broadcastControlLocks();
                } else {
                    this.syncControlLockPruneTimer();
                }
            }, 3000);
        } else if (!hasLocks && this.controlLockPruneTimer) {
            clearInterval(this.controlLockPruneTimer);
            this.controlLockPruneTimer = null;
        }
    }

    private matchManifestEntries(
        source: string,
        accessedAssets: readonly string[],
        manifest: readonly AssetManifestEntry[],
        filePath: string,
    ): { entries: AssetManifestEntry[]; hasUnindexedAccess: boolean } {
        const byPath = new Map<string, AssetManifestEntry>();
        const byLower = new Map<string, AssetManifestEntry>();
        for (const entry of manifest) {
            byPath.set(entry.path, entry);
            byLower.set(entry.path.toLowerCase(), entry);
        }
        const matched = new Map<string, AssetManifestEntry>();
        let hasUnindexedAccess = false;
        for (const raw of accessedAssets) {
            const cleaned = raw
                .replace(/\\/g, '/')
                .replace(/^\.\//, '')
                .replace(/^\/+/, '');
            if (!cleaned || cleaned.startsWith('builtin/')) {
                continue;
            }
            const exact =
                byPath.get(cleaned) ?? byLower.get(cleaned.toLowerCase());
            if (exact) {
                matched.set(exact.path, exact);
            } else {
                hasUnindexedAccess = true;
            }
        }
        for (const entry of findReferencedManifestEntriesFromList(
            source,
            manifest,
            filePath,
        )) {
            matched.set(entry.path, entry);
        }
        return { entries: [...matched.values()], hasUnindexedAccess };
    }

    async requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        senderId = this.peerRegistry.selfId,
        scope?: PlaybackRunScope,
    ): Promise<SessionPlaybackCommand> {
        const gen = ++this.playbackRequestGen;
        const isCurrent = () =>
            !this.disposed && gen === this.playbackRequestGen;
        const assertCurrent = () => {
            if (!isCurrent()) {
                throw new Error('Playback start cancelled');
            }
        };
        await this.controlQueue.drain();
        assertCurrent();
        const normalized = normalizeRelativePath(bufferPath);
        const existingSource = this.docs.getContent(normalized);
        let source: string;
        if (existingSource === null) {
            const loaded = await this.files.loadFile(normalized);
            assertCurrent();
            source = this.docs.getContent(normalized) ?? loaded.content;
        } else {
            source = existingSource;
        }

        const syncedShas = new Set<string>();
        const maxPasses = 3;

        for (let pass = 0; pass < maxPasses; pass++) {
            const liveTree = buildPatchDocumentTree(
                parseShoreline(source, {
                    cache: false,
                    recover: true,
                }),
            );
            const playingThisBuffer = this.playback.isPlayingBuffer(normalized);
            const committedSources = playingThisBuffer
                ? this.playback.getCommittedSlotSources(normalized)
                : null;
            const keepSlotIds = new Set<string>([
                ...liveTree.slots.map((s) => s.id),
                ...(committedSources ? committedSources.keys() : []),
            ]);
            const hasBrokenSlots = liveTree.slots.some(
                (s) =>
                    s.kind === 'broken' ||
                    Boolean(s.broken) ||
                    s.validity === 'syntax_error',
            );
            if (
                !hasBrokenSlots &&
                this.claims.pruneBufferSlots(normalized, keepSlotIds)
            ) {
                this.broadcastClaims();
            }
            if (
                playingThisBuffer &&
                this.facetTracker.onPlaybackCommitted(
                    normalized,
                    source,
                    committedSources,
                    this.claims,
                    (rel) => this.docs.resolveRelativePosition(normalized, rel),
                )
            ) {
                this.broadcastClaims();
            }
            const claimedByOthers = this.claims.slotsClaimedByOthers(
                normalized,
                senderId,
            );
            const unclaimedSettings = liveTree.slots
                .filter(
                    (s) =>
                        (s.kind === 'globalSetting' ||
                            s.kind === 'globalCall') &&
                        ![...claimedByOthers].some((cid) =>
                            belongsToSlot(cid, s.id),
                        ),
                )
                .map((s) => s.id);

            let targetSlotIds: string[] | undefined;
            let excludedClaimIds: ReadonlySet<string> | undefined;
            if (scope?.mode === 'claimed') {
                const mine = this.claims.claimedSlotsForPeer(
                    normalized,
                    senderId,
                );
                if (mine.length > 0) {
                    targetSlotIds = [
                        ...new Set([...mine, ...unclaimedSettings]),
                    ];
                } else {
                    targetSlotIds = [];
                }
            } else if (scope?.mode === 'slots') {
                targetSlotIds = [...scope.slotIds];
            } else if (scope?.mode === 'all') {
                if (playingThisBuffer && claimedByOthers.size > 0) {
                    excludedClaimIds = claimedByOthers;
                }
            } else if (playingThisBuffer) {
                // Host-authoritative default: if the sender holds claims in this
                // playing buffer, apply only their claimed edits; otherwise run
                // unscoped while protecting other peers' active claims.
                const mine = this.claims.claimedSlotsForPeer(
                    normalized,
                    senderId,
                );
                if (mine.length > 0) {
                    targetSlotIds = [
                        ...new Set([...mine, ...unclaimedSettings]),
                    ];
                } else if (claimedByOthers.size > 0) {
                    excludedClaimIds = claimedByOthers;
                }
            }

            const prepared = this.playback.prepareRun(
                normalized,
                source,
                targetSlotIds,
                excludedClaimIds,
            );
            const { accessedAssets, runtimeErrors } =
                await this.playback.validatePrepared(
                    normalized,
                    prepared,
                    isCurrent,
                );
            assertCurrent();

            const { effectiveSource } = this.playback.resolveMerge(
                prepared,
                runtimeErrors,
            );

            // Phase 1 (Prepare barrier): sync any uncached assets AND have both
            // Host and every Guest compile, decode, build Rust DSP modules and
            // run `prepare_resources` on the exact `effectiveSource` BEFORE the
            // Host stamps `originHostMs` / `atBar` and broadcasts Phase 2 commit.
            if (this.peerRegistry.guests.size > 0) {
                let manifest = await this.assetStore.waitReady();
                assertCurrent();
                let matched = this.matchManifestEntries(
                    effectiveSource,
                    accessedAssets,
                    manifest,
                    normalized,
                );
                if (matched.hasUnindexedAccess) {
                    await this.files.refreshWorkspace();
                    assertCurrent();
                    manifest = await this.assetStore.waitReady();
                    assertCurrent();
                    matched = this.matchManifestEntries(
                        effectiveSource,
                        accessedAssets,
                        manifest,
                        normalized,
                    );
                }
                const needed = matched.entries.filter(
                    (e) => !syncedShas.has(e.sha256.toLowerCase()),
                );
                if (this.peerRegistry.guests.size > 0) {
                    const hostPrepareAc = new AbortController();
                    this.activeHostPrepareAc?.abort();
                    this.activeHostPrepareAc = hostPrepareAc;
                    const barrierPromise = this.assetBarrier.prepare(
                        normalized,
                        needed,
                        this.peerRegistry.guests,
                        effectiveSource,
                    );
                    const hostPreparePromise = this.bridge.prepareSessionPatch
                        ? this.bridge.prepareSessionPatch(
                              normalized,
                              effectiveSource,
                              hostPrepareAc.signal,
                          )
                        : Promise.resolve();
                    let syncResult: { ready: boolean; error?: string };
                    try {
                        const [res] = await Promise.all([
                            barrierPromise,
                            hostPreparePromise.catch((err) => {
                                this.assetBarrier.cancel();
                                throw err;
                            }),
                        ]);
                        syncResult = res;
                    } catch (err) {
                        hostPrepareAc.abort();
                        this.bridge.discardPreparedSessionPatch?.();
                        throw err;
                    } finally {
                        if (this.activeHostPrepareAc === hostPrepareAc) {
                            this.activeHostPrepareAc = null;
                        }
                    }
                    if (!syncResult.ready) {
                        this.bridge.discardPreparedSessionPatch?.();
                        throw new Error(
                            syncResult.error ?? 'Playback start cancelled',
                        );
                    }
                    assertCurrent();
                    for (const entry of needed) {
                        syncedShas.add(entry.sha256.toLowerCase());
                    }
                    if (needed.length > 0) {
                        const latestSource =
                            this.docs.getContent(normalized) ?? source;
                        if (latestSource !== source && pass + 1 < maxPasses) {
                            this.bridge.discardPreparedSessionPatch?.();
                            source = latestSource;
                            continue;
                        }
                    }
                } else if (this.assetBarrier.isActive()) {
                    this.assetBarrier.cancel();
                }
            } else if (this.assetBarrier.isActive()) {
                this.assetBarrier.cancel();
            }

            const command = this.playback.finalizeRun(
                normalized,
                trigger,
                senderId,
                tempoMeta,
                targetSlotIds,
                prepared,
                runtimeErrors,
            );
            this.controlQueue.clearBuffer(normalized);
            // Switching to a different playing buffer clears stale facet stamps &
            // auto claims left on prior buffers.
            let claimsChanged = false;
            if (!playingThisBuffer) {
                this.facetTracker.clearExcept(normalized);
                if (this.claims.clearAutoClaimsExcept(normalized)) {
                    claimsChanged = true;
                }
            }
            // Auto-release the sender's claims on slots that committed cleanly and
            // sync the facet tracker's baseline against the newly committed sources.
            const released = this.claims.releaseSlotsForPeer(
                normalized,
                senderId,
                this.playback.getLastCommittedSlotIds(),
            );
            const prunedAfterCommit = this.facetTracker.onPlaybackCommitted(
                normalized,
                this.docs.getContent(normalized),
                this.playback.getCommittedSlotSources(normalized),
                this.claims,
                (rel) => this.docs.resolveRelativePosition(normalized, rel),
            );
            if (claimsChanged || released || prunedAfterCommit) {
                this.broadcastClaims();
            }
            return command;
        }

        throw new Error('Playback start cancelled');
    }

    cancelAssetSync(): boolean {
        if (!this.assetBarrier.isActive() && !this.activeHostPrepareAc) {
            return false;
        }
        this.playbackRequestGen += 1;
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.bridge.discardPreparedSessionPatch?.();
        return this.assetBarrier.cancel();
    }

    requestPlaybackStop(
        senderId = this.peerRegistry.selfId,
    ): SessionPlaybackCommand {
        this.playbackRequestGen += 1;
        this.activeHostPrepareAc?.abort();
        this.activeHostPrepareAc = null;
        this.bridge.discardPreparedSessionPatch?.();
        this.assetBarrier.cancel();
        this.facetTracker.clearAll();
        if (this.claims.clearAutoClaims()) {
            this.broadcastClaims();
        }
        return this.playback.stop(senderId);
    }

    onAssetSyncProgress(
        peerId: string,
        update: {
            syncId: string;
            bytesDone: number;
            bytesTotal: number;
            done: boolean;
            error?: string;
            needsTransfer?: boolean;
            assetCount?: number;
        },
    ): void {
        this.assetBarrier.handlePeerProgress(peerId, update);
    }

    loadFile(
        normalizedPath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        return this.files.loadFile(normalizedPath);
    }

    waitAssetManifest() {
        return this.assetStore.waitReady();
    }

    onControlApply(event: SessionControlApplyEvent, senderId: string): void {
        const isLive =
            (event.kind === 'slider' ||
                event.kind === 'mixer' ||
                event.kind === 'inlinePanel') &&
            event.live === true;
        const lockId = controlLockIdForApplyEvent(event);
        if (lockId) {
            if (
                this.controlLocks.isBlockedForPeer(
                    event.bufferPath,
                    lockId,
                    senderId,
                )
            ) {
                return;
            }
            if (isLive) {
                this.controlLocks.refresh(event.bufferPath, lockId, senderId);
            }
        }
        if (!isLive && this.playback.isPlayingBuffer(event.bufferPath)) {
            const intent = controlApplyEventToIntent(event);
            if (
                intent &&
                this.playback.applyLiveControlToCommitted(
                    event.bufferPath,
                    intent,
                    { style: this.bridge.getCodeStyle() },
                )
            ) {
                const pruned = this.facetTracker.onPlaybackCommitted(
                    event.bufferPath,
                    this.docs.getContent(event.bufferPath),
                    this.playback.getCommittedSlotSources(event.bufferPath),
                    this.claims,
                    (rel) =>
                        this.docs.resolveRelativePosition(
                            event.bufferPath,
                            rel,
                        ),
                );
                if (pruned) {
                    this.broadcastClaims();
                }
            }
        }
        const isHostSender = senderId === this.peerRegistry.selfId;
        if (!isHostSender) {
            this.bridge.onControlApply?.(event);
        }
        const excludePeerId = isHostSender ? undefined : senderId;
        if (isLive) {
            this.peerRegistry.broadcastControlBestEffort(
                { event, type: 'controlApply' },
                excludePeerId,
            );
        } else {
            this.peerRegistry.broadcastControl(
                { event, type: 'controlApply' },
                excludePeerId,
            );
        }
    }

    onCursor(peerId: string, cursor: RemoteCursorState | null): void {
        this.bridge.onCursor?.({ cursor, peerId });
    }

    refreshWorkspace(): Promise<void> {
        return this.files.refreshWorkspace();
    }
}
