import type { Duplex } from 'node:stream';
import {
    belongsToSlot,
    buildPatchDocumentTree,
    diffSlotFacets,
    facetCovers,
    parseFacetId,
    parseShoreline,
} from '@shoreline/lang';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { isSessionUntitledPath, normalizeLf } from '../../shared/sessionPaths';
import type {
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
import { HostControlCommitQueue } from './hostControlQueue';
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
    private hostActiveEditor: string | null = null;

    private readonly assetStore: HostAssetStore;
    private readonly assetBarrier: HostAssetBarrier;
    readonly docs: WorkspaceDocStore;
    private readonly files: HostFileStore;
    readonly peerRegistry: HostPeerRegistry;
    private readonly playback: HostPlaybackController;
    private readonly claims = new HostClaimStore();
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
                this.peerRegistry.deletePaths(normalized);
                this.playback.deletePath(normalized);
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
                    fileTree: this.fileTree,
                    lastPlayback: this.playback.getLastPlayback(),
                    openEditors: [...this.openEditors],
                }),
                isDisposed: () => this.disposed,
                onGuestAdmitted: (peerId, guest) =>
                    registerHostRpcResponders(this, peerId, guest),
                onGuestControl: (peerId, msg) =>
                    handleGuestControlMessage(this, peerId, msg),
                onGuestYjs: (peerId, guest, msg) => {
                    handleGuestYjsSync(this.docs, peerId, guest, msg);
                    this.scheduleCleanAutoClaimPrune(msg.filePath);
                },
                onPeerDisconnected: (peerId) => {
                    this.bridge.onCursor?.({ cursor: null, peerId });
                    this.assetBarrier.handlePeerDisconnected(peerId);
                    if (this.claims.releaseAllForPeer(peerId)) {
                        this.peerRegistry.broadcastControl({
                            claims: this.claims.getSnapshot(),
                            type: 'claims',
                        });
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
            fileTree: this.fileTree,
            hostActiveEditor: this.hostActiveEditor,
            hostName: this.peerRegistry.selfName,
            openEditors: [...this.openEditors],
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
        for (const timer of this.cleanPruneTimers.values()) {
            clearTimeout(timer);
        }
        this.cleanPruneTimers.clear();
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

    private readonly cleanPruneTimers = new Map<
        string,
        ReturnType<typeof setTimeout>
    >();

    private scheduleCleanAutoClaimPrune(normalizedPath: string): void {
        if (this.disposed || !this.playback.isPlaying()) {
            return;
        }
        const prev = this.cleanPruneTimers.get(normalizedPath);
        if (prev) {
            clearTimeout(prev);
        }
        const timer = setTimeout(() => {
            this.cleanPruneTimers.delete(normalizedPath);
            if (!this.disposed) {
                this.pruneCleanAutoClaimsNow(normalizedPath);
            }
        }, 160);
        this.cleanPruneTimers.set(normalizedPath, timer);
    }

    private pruneCleanAutoClaimsNow(normalizedPath: string): void {
        const committed = this.playback.getCommittedSlotSources(normalizedPath);
        const source = this.docs.getContent(normalizedPath);
        if (!committed || source === null) {
            return;
        }
        const tree = buildPatchDocumentTree(
            parseShoreline(source, { cache: false, recover: true }),
        );
        const dirtyBySlot = new Map<string, readonly string[]>();
        const changed = this.claims.pruneCleanAutoClaims(
            normalizedPath,
            (claimId) => {
                const { slotId } = parseFacetId(claimId);
                const liveSlot = tree.byId.get(slotId);
                const committedText = committed.get(slotId);
                if (
                    !liveSlot ||
                    liveSlot.broken ||
                    liveSlot.validity === 'syntax_error' ||
                    committedText === undefined
                ) {
                    return false;
                }
                let dirtyFacets = dirtyBySlot.get(slotId);
                if (!dirtyFacets) {
                    dirtyFacets = diffSlotFacets(
                        committedText,
                        liveSlot.sourceText,
                        slotId,
                    ).facets.map((f) => f.facetId);
                    dirtyBySlot.set(slotId, dirtyFacets);
                }
                return !dirtyFacets.some((fid) => facetCovers(claimId, fid));
            },
        );
        if (changed) {
            this.broadcastClaims();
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
        this.scheduleCleanAutoClaimPrune(normalized);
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
        this.peerRegistry.broadcastControl({
            event: sanitized,
            type: 'controlApply',
        });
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

    private broadcastOpenEditors(): void {
        const openEditors = [...this.openEditors];
        this.peerRegistry.broadcastControl({
            openEditors,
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
            this.docs.delete(normalized);
            this.peerRegistry.deletePaths(normalized);
            this.playback.deletePath(normalized);
            this.controlQueue.deletePaths(normalized);
            if (this.claims.deletePath(normalized)) {
                this.broadcastClaims();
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
    ): Promise<ControlCommitResult> {
        return this.controlQueue.enqueue(intent);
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
        const isHost = senderId === this.peerRegistry.selfId;
        const changed = this.claims.release(
            normalized,
            slotId,
            senderId,
            isHost,
        );
        if (changed) {
            this.broadcastClaims();
        }
        return changed;
    }

    private broadcastClaims(): void {
        const claims = this.claims.getSnapshot();
        this.peerRegistry.broadcastControl({ claims, type: 'claims' });
        this.emitState();
    }

    async requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        senderId = this.peerRegistry.selfId,
        scope?: PlaybackRunScope,
    ): Promise<SessionPlaybackCommand> {
        await this.controlQueue.drain();
        const normalized = normalizeRelativePath(bufferPath);
        let source = this.docs.getContent(normalized);
        if (source === null) {
            const loaded = await this.files.loadFile(normalized);
            source = this.docs.getContent(normalized) ?? loaded.content;
        }
        this.controlQueue.clearBuffer(normalized);
        const liveTree = buildPatchDocumentTree(
            parseShoreline(source, {
                cache: false,
                recover: true,
            }),
        );
        const liveSlotIds = new Set(liveTree.slots.map((s) => s.id));
        const hasBrokenSlots = liveTree.slots.some((s) => s.kind === 'broken');
        if (
            !hasBrokenSlots &&
            this.claims.pruneBufferSlots(normalized, liveSlotIds)
        ) {
            this.broadcastClaims();
        }
        this.pruneCleanAutoClaimsNow(normalized);
        const claimedByOthers = this.claims.slotsClaimedByOthers(
            normalized,
            senderId,
        );
        const unclaimedSettings = liveTree.slots
            .filter(
                (s) =>
                    (s.kind === 'globalSetting' || s.kind === 'globalCall') &&
                    ![...claimedByOthers].some((cid) =>
                        belongsToSlot(cid, s.id),
                    ),
            )
            .map((s) => s.id);

        let targetSlotIds: string[] | undefined;
        let excludedClaimIds: ReadonlySet<string> | undefined;
        if (scope?.mode === 'claimed') {
            const mine = this.claims.claimedSlotsForPeer(normalized, senderId);
            if (mine.length > 0) {
                targetSlotIds = [...new Set([...mine, ...unclaimedSettings])];
            } else {
                targetSlotIds = [];
            }
        } else if (scope?.mode === 'slots') {
            targetSlotIds = [...scope.slotIds];
        } else if (this.playback.isPlaying() && claimedByOthers.size > 0) {
            // Protect other peers' actively claimed in-progress slots & facets
            // when running unscoped while playback is already active.
            excludedClaimIds = claimedByOthers;
        }

        // When starting from stopped with connected guests, pre-sync all
        // assets referenced by the patch so every machine starts in lockstep.
        if (!this.playback.isPlaying() && this.peerRegistry.guests.size > 0) {
            const manifest = await this.assetStore.waitReady();
            if (this.disposed) {
                throw new Error('Playback start cancelled');
            }
            const needed = findReferencedManifestEntriesFromList(
                source,
                manifest,
                normalized,
            );
            if (needed.length > 0 && this.peerRegistry.guests.size > 0) {
                const syncResult = await this.assetBarrier.prepare(
                    normalized,
                    needed,
                    this.peerRegistry.guests,
                );
                if (!syncResult.ready || this.disposed) {
                    throw new Error(
                        syncResult.error ?? 'Playback start cancelled',
                    );
                }
            }
        }

        const command = this.playback.run(
            normalized,
            source,
            trigger,
            senderId,
            tempoMeta,
            targetSlotIds,
            excludedClaimIds,
        );
        // Auto-release the sender's claims on slots that committed cleanly.
        if (
            this.claims.releaseSlotsForPeer(
                normalized,
                senderId,
                this.playback.getLastCommittedSlotIds(),
            )
        ) {
            this.broadcastClaims();
        }
        return command;
    }

    requestPlaybackStop(
        senderId = this.peerRegistry.selfId,
    ): SessionPlaybackCommand {
        this.assetBarrier.cancel();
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

    onControlApply(event: SessionControlApplyEvent): void {
        this.bridge.onControlApply?.(event);
    }

    onCursor(peerId: string, cursor: RemoteCursorState | null): void {
        this.bridge.onCursor?.({ cursor, peerId });
    }

    refreshWorkspace(): Promise<void> {
        return this.files.refreshWorkspace();
    }
}
