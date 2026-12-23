import type { Duplex } from 'node:stream';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { isSessionUntitledPath } from '../../shared/sessionPaths';
import type {
    ControlCommitResult,
    HostSessionOptions,
    InitialHostBuffer,
    RemoteCursorState,
    SemanticControlIntent,
    SessionCancelRunResult,
    SessionControlApplyEvent,
    SessionNotice,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SessionSnapshot,
    SessionStatus,
} from '../../shared/sessionTypes';
import { sanitizeCursor } from './clockSync';
import { adoptedRun } from './hostAdoptPlaying';
import { HostAssetBarrier, type AssetProgressUpdate } from './hostAssetBarrier';
import { HostAssetStore } from './hostAssetStore';
import { HostControlCommitQueue } from './hostControlQueue';
import { HostFileStore } from './hostFileStore';
import { HostHeldGates } from './hostHeldGates';
import { applyHostControlEvent, liveAnchorFor } from './hostLiveControl';
import { HostOpenEditors } from './hostOpenEditors';
import { HostPeerRegistry } from './hostPeers';
import { HostPlaybackController } from './hostPlayback';
import { HostPlaybackRunner } from './hostPlaybackRunner';
import { HostSlotClaims } from './hostSlotClaims';
import { matchesOrUnder } from './sessionPathMaps';
import {
    handleGuestControlMessage,
    handleGuestYjsSync,
    registerHostRpcResponders,
    type HostRpcTarget,
} from './hostRpc';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { sanitizeControlApplyEvent } from './protocolControlSchemas';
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
    private readonly editors: HostOpenEditors;

    private readonly assetStore: HostAssetStore;
    private readonly assetBarrier: HostAssetBarrier;
    readonly docs: WorkspaceDocStore;
    private readonly files: HostFileStore;
    readonly peerRegistry: HostPeerRegistry;
    private readonly playback: HostPlaybackController;
    private readonly slotClaims: HostSlotClaims;
    private readonly runner: HostPlaybackRunner;
    private readonly controlQueue: HostControlCommitQueue;
    private readonly heldGates = new HostHeldGates();
    private readonly initialPlaying: HostSessionOptions['initialPlaying'];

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
            localPeerId: () => this.peerRegistry.selfId,
            onTextMutated: (mutation) => {
                if (
                    !this.disposed &&
                    this.playback.isHeard(mutation.filePath)
                ) {
                    this.slotClaims.handleTextMutation(mutation);
                }
            },
            // Only a buffer being heard takes scoped runs, which read its
            // history; every other buffer runs whole.
            parsesWhole: (filePath, text) =>
                !this.playback.isHeard(filePath) ||
                this.slotClaims.parsesWhole(filePath, text),
        });
        this.playback = new HostPlaybackController(bridge, (command) => {
            this.peerRegistry.broadcastControl({ command, type: 'playback' });
        });
        this.slotClaims = new HostSlotClaims({
            broadcastControl: (msg) => this.peerRegistry.broadcastControl(msg),
            docs: this.docs,
            emitState: () => this.emitState(),
            getSchemas: () => this.bridge.getSchemas?.(),
            isDisposed: () => this.disposed,
            playback: this.playback,
        });
        this.editors = new HostOpenEditors(options, (state) => {
            this.peerRegistry.broadcastControl({
                ...state,
                type: 'openEditors',
            });
            this.emitState();
        });
        this.files = new HostFileStore({
            bridge,
            docs: this.docs,
            isDisposed: () => this.disposed,
            isListed: (path) => this.editors.isOpen(path),
            onFileSaved: (filePath, content) =>
                this.peerRegistry.broadcastControl({
                    content,
                    filePath,
                    type: 'fileSaved',
                }),
            onPathDeleted: (normalized) => {
                const playing = this.playback.getActiveBufferPath();
                const wasPlayingDeleted =
                    playing !== null && matchesOrUnder(playing, normalized);
                const editorsChanged = this.editors.deletePath(normalized);
                this.forgetPath(normalized, wasPlayingDeleted);
                if (editorsChanged) {
                    this.editors.publish();
                }
                this.peerRegistry.broadcastControl({
                    path: normalized,
                    type: 'pathDeleted',
                });
            },
            onPathRenamed: (oldNorm, newNorm) => {
                this.runner.cancelRunOn(oldNorm);
                this.peerRegistry.remapPaths(oldNorm, newNorm);
                this.playback.remapPath(oldNorm, newNorm);
                this.slotClaims.remapFacets(oldNorm, newNorm);
                this.controlQueue.remapPaths(oldNorm, newNorm);
                const editorsChanged = this.editors.remapPath(oldNorm, newNorm);
                this.slotClaims.remapClaimsAndLocks(oldNorm, newNorm);
                if (editorsChanged) {
                    this.editors.publish();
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
                    {
                        fromTrackOverride,
                        liveAnchor: liveAnchorFor(this.docs, intent),
                        style,
                    },
                );
            },
        });
        this.peerRegistry = new HostPeerRegistry(
            options.displayName,
            this.assetStore,
            {
                emitState: () => this.emitState(),
                getWelcomeState: () => ({
                    activeEditor: this.editors.getActiveEditor(),
                    claims: this.slotClaims.getClaimsSnapshot(),
                    controlLocks: this.slotClaims.getControlLocksSnapshot(),
                    fileTree: this.fileTree,
                    ...this.playback.getJoinState(),
                    ...this.editors.getState(),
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
                    this.slotClaims.releaseLocksOf(peerId);
                    for (const release of this.heldGates.releaseAll(peerId)) {
                        this.onControlApply(release, peerId);
                    }
                },
            },
        );
        this.runner = new HostPlaybackRunner({
            assetBarrier: this.assetBarrier,
            assetStore: this.assetStore,
            bridge,
            controlQueue: this.controlQueue,
            docs: this.docs,
            files: this.files,
            isDisposed: () => this.disposed,
            peerRegistry: this.peerRegistry,
            onRunDropped: ({ cancelledBy, isPartial, senderId }) =>
                this.notify(senderId, {
                    by: this.nameOf(cancelledBy),
                    isPartial,
                    kind: 'updateDropped',
                }),
            playback: this.playback,
            slotClaims: this.slotClaims,
        });
        this.files.seedInitialBuffers(options.initialBuffers);
        this.initialPlaying = options.initialPlaying;
    }

    getSnapshot(): SessionSnapshot {
        return {
            assetSync: this.assetBarrier.getState(),
            claims: this.slotClaims.getClaimsSnapshot(),
            clockOffsetMs: 0,
            controlLocks: this.slotClaims.getControlLocksSnapshot(),
            fileTree: this.fileTree,
            hostActiveEditor: this.editors.getActiveEditor(),
            hostName: this.peerRegistry.selfName,
            ...this.editors.getState(),
            peers: this.peerRegistry.getPeersSnapshot(),
            closeRequests: this.editors.getCloseRequests((peerId) =>
                this.currentNameOf(peerId),
            ),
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
        // A host already playing keeps playing: the session starts from its
        // patch at the bar it has reached, so a guest joins into it.
        const adopted = adoptedRun(
            this.initialPlaying,
            this.bridge.getPlayingPatch?.() ?? null,
            this.peerRegistry.selfId,
        );
        if (adopted) {
            this.playback.adopt(adopted);
        }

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
        this.slotClaims.dispose();
        this.runner.cancelPending();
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
        return this.files.openFile(normalizeRelativePath(relativePath));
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
            this.editors.setActiveEditor(normalized.filePath);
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
        this.slotClaims.setControlLock(normalized, controlId, locked, senderId);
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
        return this.editors.getState();
    }

    async openSharedEditor(relativePath: string): Promise<void> {
        const normalized = normalizeRelativePath(relativePath);
        await this.files.openFile(normalized);
        this.editors.open(normalized);
    }

    createUntitledBuffer(content: string): { path: string } {
        return { path: this.editors.createUntitled(this.docs, content) };
    }

    /** Shares a buffer the host opened before the session could list it. */
    shareBuffer(buffer: InitialHostBuffer): void {
        this.files.seedInitialBuffers([buffer]);
        this.editors.open(normalizeRelativePath(buffer.path));
    }

    /**
     * Closes a tab for everyone, and returns whether it did: one with unsaved
     * edits closes only with `discard`, which drops them.
     */
    closeSharedEditor(relativePath: string, discard = false): boolean {
        const normalized = normalizeRelativePath(relativePath);
        if (
            !discard &&
            this.editors.isOpen(normalized) &&
            this.hasUnsavedEdits(normalized)
        ) {
            return false;
        }
        this.editors.close(normalized, () => {
            if (!isSessionUntitledPath(normalized)) {
                if (discard) {
                    this.files.discardEdits(normalized);
                }
                return;
            }
            const wasPlaying = this.playback.isPlayingBuffer(normalized);
            this.docs.delete(normalized);
            this.forgetPath(normalized, wasPlaying);
        });
        return true;
    }

    /**
     * Closes a tab for a guest, or asks the host first when that gives up
     * unsaved edits. Returns whether the host was asked.
     */
    requestEditorClose(relativePath: string, peerId: string): boolean {
        const normalized = normalizeRelativePath(relativePath);
        if (!this.editors.isOpen(normalized)) {
            return false;
        }
        if (this.closeSharedEditor(normalized)) {
            return false;
        }
        this.editors.requestClose(normalized, peerId, this.nameOf(peerId));
        this.emitState();
        return true;
    }

    private hasUnsavedEdits(normalized: string): boolean {
        const content = this.docs.getContent(normalized);
        return (
            content !== null &&
            content !== this.docs.getSavedContent(normalized) &&
            !(isSessionUntitledPath(normalized) && content.trim() === '')
        );
    }

    /** Keeps a tab guests asked to close, and tells them. */
    declineClose(relativePath: string): void {
        const path = normalizeRelativePath(relativePath);
        for (const peerId of this.editors.takeCloseRequest(path)) {
            this.notify(peerId, { kind: 'closeDeclined', path });
        }
        this.emitState();
    }

    private currentNameOf(peerId: string): string | undefined {
        return this.peerRegistry.getPeersSnapshot().find((p) => p.id === peerId)
            ?.name;
    }

    private nameOf(peerId: string): string {
        return this.currentNameOf(peerId) ?? 'Someone';
    }

    private notify(peerId: string, notice: SessionNotice): void {
        if (peerId === this.peerRegistry.selfId) {
            this.bridge.onNotice?.(notice);
        } else {
            this.peerRegistry.guests
                .get(peerId)
                ?.channels.sendControl({ notice, type: 'notice' });
        }
    }

    /**
     * Drops all per-path state at or under a removed path; removing the
     * playing buffer stops playback, and a run of a removed buffer is
     * cancelled.
     */
    private forgetPath(normalized: string, wasPlaying: boolean): void {
        this.runner.cancelRunOn(normalized);
        this.peerRegistry.deletePaths(normalized);
        if (wasPlaying) {
            this.requestPlaybackStop(this.peerRegistry.selfId);
        } else {
            this.playback.deletePath(normalized);
            this.slotClaims.deleteFacets(normalized);
        }
        this.controlQueue.deletePaths(normalized);
        this.slotClaims.deleteClaimsAndLocks(normalized);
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
        if (this.slotClaims.isCommitLocked(intent, senderId)) {
            return Promise.resolve({ applied: false, reason: 'locked' });
        }
        return this.controlQueue.enqueue(intent, senderId);
    }

    requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        senderId = this.peerRegistry.selfId,
    ): Promise<SessionPlaybackRunResult> {
        return this.runner.run(bufferPath, trigger, senderId);
    }

    cancelQueuedRun(
        senderId = this.peerRegistry.selfId,
    ): SessionCancelRunResult {
        return this.runner.cancelQueued(senderId);
    }

    cancelAssetSync(senderId = this.peerRegistry.selfId): boolean {
        return this.runner.cancelAssetSync(senderId);
    }

    requestPlaybackStop(
        senderId = this.peerRegistry.selfId,
    ): SessionPlaybackCommand {
        this.runner.cancelPending();
        this.slotClaims.clearForStop();
        return this.playback.stop(senderId);
    }

    onAssetSyncProgress(peerId: string, update: AssetProgressUpdate): void {
        this.assetBarrier.handlePeerProgress(peerId, update);
    }

    loadFile(
        normalizedPath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        return this.files.openFile(normalizedPath);
    }

    waitAssetManifest() {
        return this.assetStore.waitReady();
    }

    onControlApply(event: SessionControlApplyEvent, senderId: string): void {
        applyHostControlEvent(
            {
                bridge: this.bridge,
                docs: this.docs,
                heldGates: this.heldGates,
                peerRegistry: this.peerRegistry,
                playback: this.playback,
                slotClaims: this.slotClaims,
            },
            event,
            senderId,
        );
    }

    onCursor(peerId: string, cursor: RemoteCursorState | null): void {
        this.bridge.onCursor?.({ cursor, peerId });
    }

    refreshWorkspace(): Promise<void> {
        this.runner.clearUnindexed();
        return this.files.refreshWorkspace();
    }
}
