import type { Duplex } from 'node:stream';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { isSessionUntitledPath } from '../../shared/sessionPaths';
import type {
    ControlCommitResult,
    HostSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionAssetSyncState,
    SessionControlApplyEvent,
    SessionNeededEdit,
    SessionNotice,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SessionSnapshot,
    SessionStatus,
    EditKind,
} from '../../shared/sessionTypes';
import { sanitizeCursor } from './clockSync';
import { adoptedRun } from './hostAdoptPlaying';
import { HostAssetBarrier, type AssetProgressUpdate } from './hostAssetBarrier';
import { HostAssetFetches } from './hostAssetFetches';
import { HostAssetStore } from './hostAssetStore';
import { HostControlCommitQueue } from './hostControlQueue';
import { HostFileStore } from './hostFileStore';
import { HeldGates } from './heldGates';
import {
    announceTempo,
    applyHostControlEvent,
    type HostControlDeps,
    moveControlsInRuns,
    playControl,
} from './hostLiveControl';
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
    private readonly assetFetches: HostAssetFetches;
    readonly docs: WorkspaceDocStore;
    private readonly files: HostFileStore;
    readonly peerRegistry: HostPeerRegistry;
    private readonly playback: HostPlaybackController;
    private readonly slotClaims: HostSlotClaims;
    private readonly runner: HostPlaybackRunner;
    private readonly controlQueue: HostControlCommitQueue;
    private readonly heldGates = new HeldGates();
    private readonly initialPlaying: HostSessionOptions['initialPlaying'];

    readonly history: SessionHostBridge['history'];
    private disposed = false;
    private disposePromise: Promise<void> | null = null;

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly createSwarm: (roomCode: string) => Hyperswarm,
        workspaceRoot: string,
        options: HostSessionOptions,
    ) {
        this.workspaceRoot = workspaceRoot;
        this.history = bridge.history;
        this.roomCode = options.roomCode
            ? normalizeRoomCode(options.roomCode)
            : generateRoomCode();
        this.assetStore = new HostAssetStore(workspaceRoot);
        const showAssetSync = () => {
            this.peerRegistry.broadcastControl({
                state: this.getAssetSync(),
                type: 'assetSync',
            });
            this.emitState();
        };
        this.assetBarrier = new HostAssetBarrier(showAssetSync);
        this.assetFetches = new HostAssetFetches(showAssetSync);
        this.docs = new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update, { excludePeerId }) => {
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
                if (!this.disposed) {
                    if (mutation.kind === 'control') {
                        this.docs.keepEdits(mutation.filePath);
                    }
                    this.slotClaims.handleTextMutation(mutation);
                    moveControlsInRuns(this.playback, mutation);
                }
            },
        });
        this.playback = new HostPlaybackController(
            bridge,
            (command) =>
                this.peerRegistry.broadcastControl({
                    command,
                    type: 'playback',
                }),
            (clock) =>
                this.peerRegistry.broadcastControl({ clock, type: 'clock' }),
        );
        this.slotClaims = new HostSlotClaims({
            broadcastControl: (msg) => this.peerRegistry.broadcastControl(msg),
            docs: this.docs,
            emitState: () => this.emitState(),
            getSchemas: () => this.bridge.getSchemas?.(),
            hostId: () => this.peerRegistry.selfId,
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
                this.tellSaved(filePath, content),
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
            onOverwritten: (normalized, authorPeerId) => {
                this.slotClaims.handleOverwrite(normalized, authorPeerId);
            },
            onPathRenamed: (oldNorm, newNorm) => {
                this.runner.cancelRunOn(oldNorm);
                this.peerRegistry.remapPaths(oldNorm, newNorm);
                this.playback.remapPath(oldNorm, newNorm);
                this.slotClaims.remapFacets(oldNorm, newNorm);
                const editorsChanged = this.editors.remapPath(oldNorm, newNorm);
                this.slotClaims.remapClaimsAndLocks(oldNorm, newNorm);
                // Before the tab list: a guest told of the new tabs first would
                // close the renamed file's tab and open another.
                this.peerRegistry.broadcastControl({
                    newPath: newNorm,
                    oldPath: oldNorm,
                    type: 'pathRenamed',
                });
                if (editorsChanged) {
                    this.editors.publish();
                }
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
            playControl: (intent, author) => {
                playControl(this.controlDeps, intent);
                if (intent.kind === 'tempo') {
                    announceTempo(this.controlDeps, intent, author);
                }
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
                    this.assetFetches.handlePeerDisconnected(peerId);
                    this.slotClaims.releaseLocksOf(peerId);
                    for (const release of this.heldGates.releaseAll(peerId)) {
                        this.onControlApply(release, peerId);
                    }
                },
            },
        );
        this.runner = new HostPlaybackRunner({
            assetBarrier: this.assetBarrier,
            assetFetches: this.assetFetches,
            assetStore: this.assetStore,
            bridge,
            controlQueue: this.controlQueue,
            docs: this.docs,
            files: this.files,
            isDisposed: () => this.disposed,
            peerRegistry: this.peerRegistry,
            playback: this.playback,
            slotClaims: this.slotClaims,
        });
        this.files.seedInitialBuffers(options.initialBuffers);
        this.initialPlaying = options.initialPlaying;
    }

    getSnapshot(): SessionSnapshot {
        return {
            assetSync: this.getAssetSync(),
            claims: this.slotClaims.getClaimsSnapshot(),
            clockOffsetMs: 0,
            controlLocks: this.slotClaims.getControlLocksSnapshot(),
            fileTree: this.fileTree,
            hostActiveEditor: this.editors.getActiveEditor(),
            hostName: this.peerRegistry.selfName,
            ...this.editors.getState(),
            peers: this.peerRegistry.getPeersSnapshot(),
            closeRequests: this.editors.getCloseRequests((peerId) =>
                this.peerRegistry.nameOf(peerId),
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

    /** What the guests are downloading, to show everyone. */
    private getAssetSync(): SessionAssetSyncState | null {
        return (
            this.assetFetches.getShown()?.state ?? this.assetBarrier.getState()
        );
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

        const swarm = this.createSwarm(this.roomCode);
        this.swarm = swarm;
        swarm.on('connection', (socket: Duplex) => {
            this.peerRegistry.handleConnection(socket);
        });

        const discovery = swarm.join(topic, { client: false, server: true });
        await discovery.flushed();
        await this.adoptPlaying();
        if (this.abortController.signal.aborted) {
            await swarm.destroy().catch(() => {});
            throw new Error('Session cancelled');
        }
        this.status = 'connected';
        this.playback.publishInitialClock();
        this.emitState(true);
        return this.getSnapshot();
    }

    /**
     * A host already playing keeps playing: the session starts from its patch
     * at the bar it has reached, so a guest joins into it. An update that waits
     * for its bar lands first.
     */
    private async adoptPlaying(): Promise<void> {
        const read = () => this.bridge.getPlayingPatch?.() ?? null;
        const { signal } = this.abortController;
        let patch = read();
        while (patch?.isChanging && !signal.aborted) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            patch = read();
        }
        if (signal.aborted) {
            return;
        }
        const adopted = adoptedRun(
            this.initialPlaying,
            patch,
            this.peerRegistry.selfId,
        );
        if (adopted) {
            this.playback.adopt(adopted);
            this.slotClaims.syncPlaying(adopted.bufferPath);
        }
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
        return this.files.openFile(normalizeRelativePath(relativePath));
    }

    closeFile(_relativePath: string): void {
        // Host retains open docs while peers or local tabs may still edit them.
    }

    applyLocalYjsUpdate(
        relativePath: string,
        update: Uint8Array,
        kind: EditKind,
    ): void {
        if (!this.isConnected()) {
            return;
        }
        const normalized = normalizeRelativePath(relativePath);
        if (!this.docs.has(normalized)) {
            return;
        }
        this.docs.applyLocalRendererUpdate(normalized, update, kind);
    }

    syncHostFileFromDisk(relativePath: string, diskContent: string): void {
        try {
            const normalized = normalizeRelativePath(relativePath);
            this.docs.syncFromDisk(normalized, diskContent);
            const saved = this.docs.getSavedContent(normalized);
            if (saved !== null) {
                this.tellSaved(normalized, saved);
            }
        } catch {
            // Ignore paths outside workspace or ignored names.
        }
    }

    /** Tells everyone what a file's disk holds, which its edits are unsaved against. */
    private tellSaved(filePath: string, content: string): void {
        this.bridge.onFileSaved(filePath, content);
        this.peerRegistry.broadcastControl({
            content,
            filePath,
            type: 'fileSaved',
        });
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

    /** Tells every guest the history of the file at `relativePath` gained records. */
    historyChanged(relativePath: string): void {
        this.peerRegistry.broadcastControl({
            path: normalizeRelativePath(relativePath),
            type: 'historyChanged',
        });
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
                    this.docs.discardEdits(normalized);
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
        if (this.closeSharedEditor(normalized)) {
            return false;
        }
        this.editors.requestClose(normalized, peerId);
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
            this.peerRegistry.selfId,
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
        accepted: readonly SessionNeededEdit[] = [],
        senderId = this.peerRegistry.selfId,
    ): Promise<SessionPlaybackRunResult> {
        return this.runner.run(bufferPath, trigger, senderId, accepted);
    }

    cancelQueuedUpdate(senderId = this.peerRegistry.selfId): boolean {
        return this.runner.cancelQueued(senderId);
    }

    cancelAssetSync(): boolean {
        return this.runner.cancelAssetSync();
    }

    requestPlaybackStop(
        senderId = this.peerRegistry.selfId,
    ): SessionPlaybackCommand {
        this.runner.cancelPending();
        this.assetBarrier.cancel();
        this.slotClaims.clearForStop();
        return this.playback.stop(senderId);
    }

    onAssetSyncProgress(peerId: string, update: AssetProgressUpdate): void {
        this.assetBarrier.handlePeerProgress(peerId, update);
        this.assetFetches.handlePeerProgress(peerId, update);
    }

    loadFile(normalizedPath: string): Promise<{ savedContent: string }> {
        return this.files.loadFile(normalizedPath);
    }

    waitAssetManifest() {
        return this.assetStore.waitReady();
    }

    onControlApply(event: SessionControlApplyEvent, senderId: string): void {
        applyHostControlEvent(this.controlDeps, event, senderId);
    }

    private get controlDeps(): HostControlDeps {
        return {
            bridge: this.bridge,
            docs: this.docs,
            heldGates: this.heldGates,
            peerRegistry: this.peerRegistry,
            playback: this.playback,
            slotClaims: this.slotClaims,
        };
    }

    onCursor(peerId: string, cursor: RemoteCursorState | null): void {
        this.bridge.onCursor?.({ cursor, peerId });
    }

    refreshWorkspace(): Promise<void> {
        this.runner.clearUnindexed();
        return this.files.refreshWorkspace();
    }
}
