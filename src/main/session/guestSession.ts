import { randomUUID } from 'node:crypto';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    ControlCommitResult,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionAssetSyncState,
    SessionClockState,
    SessionControlApplyEvent,
    SessionControlLocks,
    SessionPeer,
    SessionNeededEdit,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SessionSlotClaims,
    SessionSnapshot,
    SessionStatus,
    EditKind,
} from '../../shared/sessionTypes';
import { isLiveControlApplyEvent } from '../../shared/playingControls';
import { defaultClock, sanitizeCursor, sanitizeDisplayName } from './clockSync';
import type { StreamBlobToWriter } from './assetBlobWriter';
import { GuestAssetCache } from './guestAssetCache';
import { GuestAssetSync } from './guestAssetSync';
import { GuestClockSync } from './guestClockSync';
import { GuestConnection } from './guestConnection';
import {
    handleGuestHostMessage,
    type GuestMessageContext,
    type GuestWelcomeWaiter,
} from './guestControlHandler';
import { GuestFileClient } from './guestFileClient';
import {
    requestEditorTabChange,
    requestPromoteUntitled,
    requestUntitledBuffer,
} from './guestOpenEditors';
import type {
    GuestFetchRequest,
    GuestPrepareRequest,
} from './guestPrepareAssets';
import { GuestTransport } from './guestTransport';
import { HeldGates } from './heldGates';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { sanitizeControlApplyEvent } from './protocolControlSchemas';
import { guestKeyFor, normalizeRoomCode } from './roomCode';
import type { SessionHostBridge } from './sessionTypesInternal';
import { WorkspaceDocStore } from './workspaceDoc';

/**
 * Guest role implementation for a live multiplayer session.
 * Coordinates Hyperswarm connection, Yjs document reconciliation, streaming
 * asset cache, RPC/control forwarding, and wall-clock sync.
 */
export class GuestSession implements GuestMessageContext {
    readonly role = 'guest' as const;
    status: SessionStatus = 'connecting';
    awaitingApproval = false;
    /** Whether it is on its way back, until its files are in sync again. */
    reconnecting = false;
    isAway = false;
    private readonly roomCode: string;
    selfId: string = randomUUID();
    private selfName: string;
    hostName: string | null = null;
    peers: SessionPeer[] = [];
    claims: SessionSlotClaims = {};
    controlLocks: SessionControlLocks = {};
    assetSync: SessionAssetSyncState | null = null;
    fileTree: FileTreeEntry[] = [];
    openEditors: string[] = [];
    openEditorsRev = 0;
    hostActiveEditor: string | null = null;
    clock: SessionClockState = defaultClock();
    manifestReady = false;
    disposed = false;

    readonly assetCache: GuestAssetCache;
    readonly docs: WorkspaceDocStore;
    readonly clockSync = new GuestClockSync();
    readonly heldGates = new HeldGates();
    readonly transport: GuestTransport;
    private readonly connection: GuestConnection;
    private readonly files: GuestFileClient;
    private readonly localAssets: GuestAssetSync;

    private manifestWaitPromise: Promise<void> | null = null;
    private disposePromise: Promise<void> | null = null;

    constructor(
        readonly bridge: SessionHostBridge,
        createSwarm: () => Hyperswarm,
        readonly onDisconnect: (reason: string) => void,
        options: JoinSessionOptions,
        installIdentity: string,
    ) {
        this.roomCode = normalizeRoomCode(options.roomCode);
        this.selfName = sanitizeDisplayName(options.displayName, 'Guest');
        this.assetCache = new GuestAssetCache(
            this.bridge.cacheRoot,
            this.selfId,
        );
        this.docs = new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update, { kind }) => {
                const ch = this.connection.channels;
                if (ch) {
                    const payload = this.docs.encodeUpdateWire(update);
                    ch.sendYjs({ filePath, kind, payload });
                }
            },
            onRendererUpdate: (filePath, update) => {
                this.bridge.onYjsUpdate({ filePath, update });
            },
        });
        this.transport = new GuestTransport(
            () => (this.isConnected() ? this.connection.channels : null),
            () => !this.reconnecting,
        );
        this.files = new GuestFileClient(
            this.docs,
            this.transport,
            () => this.disposed,
            () => this.isConnected(),
        );
        this.connection = new GuestConnection({
            createSwarm,
            docs: this.docs,
            getDisplayName: () => this.selfName,
            guestKey: guestKeyFor(this.roomCode, installIdentity),
            isAwaitingApproval: () => this.awaitingApproval,
            isConnected: () => this.status === 'connected',
            isDisposed: () => this.disposed,
            markHelloSent: () => this.clockSync.markHelloSent(),
            onAssetChunk: (msg) => this.transport.handleAssetChunk(msg),
            onControl: (msg) => handleGuestHostMessage(this, msg),
            onLost: () => this.onLost(),
            rejoins: () =>
                this.isAway
                    ? (this.peers.find(({ role }) => role === 'host')?.id ??
                      null)
                    : null,
            roomCode: this.roomCode,
        });
        this.localAssets = new GuestAssetSync({
            assetCache: this.assetCache,
            bridge: this.bridge,
            emitState: () => this.emitState(),
            getSelf: () => ({ name: this.selfName, peerId: this.selfId }),
            isDisposed: () => this.disposed,
            sendControl: (msg) => {
                this.connection.channels?.sendControl(msg);
            },
            streamBlob: this.streamBlob,
        });
    }

    get welcomeWaiter(): GuestWelcomeWaiter | null {
        return this.connection.welcomeWaiter;
    }

    set welcomeWaiter(value: GuestWelcomeWaiter | null) {
        this.connection.welcomeWaiter = value;
    }

    getSnapshot(): SessionSnapshot {
        return {
            assetSync: this.assetSync ?? this.localAssets.getOwnDownload(),
            awaitingApproval: this.awaitingApproval,
            claims: this.claims,
            clockOffsetMs: this.clockSync.roundedOffsetMs,
            controlLocks: this.controlLocks,
            fileTree: this.fileTree,
            hostActiveEditor: this.hostActiveEditor,
            hostName: this.hostName,
            openEditors: [...this.openEditors],
            openEditorsRev: this.openEditorsRev,
            peers: this.peers.map((p) => ({ ...p })),
            reconnecting: this.reconnecting,
            role: 'guest',
            roomCode: this.roomCode,
            selfId: this.selfId,
            selfName: this.selfName,
            status: this.status,
            workspaceRoot: this.assetCache.sessionWorkspaceDir,
        };
    }

    /**
     * The connection to the host was lost. The patch plays on by this
     * computer's own clock, and what is typed reaches the host once it is back.
     */
    private onLost(): void {
        if (this.isAway) {
            return;
        }
        this.isAway = true;
        this.reconnecting = true;
        // Nobody can tell it that they let go.
        for (const release of this.heldGates.releaseAll('host')) {
            this.bridge.onControlApply?.(release);
        }
        this.assetSync = null;
        this.controlLocks = {};
        this.localAssets.dropHostRequests();
        this.transport.failDownloads(
            'The connection to the host was lost',
            null,
        );
        this.bridge.discardPreparedSessionPatch();
        this.emitState();
    }

    /**
     * Shares every open file again, and closes those that are gone. Only then
     * is it back: an update asked for before would miss what was typed here.
     */
    onReconnected = (): void => {
        const { channels } = this.connection;
        if (!channels) {
            return;
        }
        const known = this.peers.find(({ id }) => id === this.selfId)?.name;
        if (known !== this.selfName) {
            channels.sendControl({ name: this.selfName, type: 'renamePeer' });
        }
        const isCurrent = () =>
            !this.disposed && this.connection.channels === channels;
        void this.files
            .reopenAll()
            .then((reopened) => {
                if (!isCurrent()) {
                    return;
                }
                for (const { path, savedContent } of reopened) {
                    if (savedContent === null) {
                        this.docs.delete(path);
                        this.bridge.onPathDeleted?.({ path });
                    } else {
                        this.docs.markSaved(path, savedContent);
                        this.bridge.onFileSaved(path, savedContent);
                    }
                }
                this.reconnecting = false;
                this.emitState();
            })
            .catch((err: unknown) => {
                // Unless the connection was lost again, connecting anew is what
                // gets the files in sync.
                if (isCurrent()) {
                    console.warn('[session] could not reopen a file:', err);
                    channels.socket.destroy();
                }
            });
    };

    /** Whether it is in the session, also while the connection is lost. */
    isConnected(): boolean {
        return this.status === 'connected' && !this.disposed;
    }

    getWorkspaceRoot(): string {
        return this.assetCache.sessionWorkspaceDir;
    }

    getDocContent(relativePath: string): string | null {
        const normalized = normalizeRelativePath(relativePath);
        if (this.files.isOpening(normalized)) {
            return null;
        }
        return this.docs.getContent(normalized);
    }

    getDocState(relativePath: string): Uint8Array | null {
        const normalized = normalizeRelativePath(relativePath);
        if (this.files.isOpening(normalized)) {
            return null;
        }
        return this.docs.encodeState(normalized);
    }

    emitState = (treeChanged = false): void => {
        if (this.disposed) {
            return;
        }
        this.bridge.onStateChange(this.getSnapshot());
        if (treeChanged) {
            this.bridge.onWorkspaceTreeChanged?.();
        }
    };

    startClockSync = (): void => {
        this.clockSync.start(() =>
            this.disposed ? null : this.connection.channels,
        );
    };

    onCancelPrepareAssets = (syncId: string): void => {
        this.localAssets.onCancelPrepareAssets(syncId);
    };

    onPrepareAssets = (request: GuestPrepareRequest): void => {
        this.localAssets.onPrepareAssets(request);
    };

    onFetchAssets = (request: GuestFetchRequest): void => {
        this.localAssets.onFetchAssets(request);
    };

    sendDocState = (filePath: string): void => {
        const payload = this.docs.encodeSyncStep2(filePath);
        if (payload) {
            this.connection.channels?.sendYjs({ filePath, payload });
        }
    };

    private readonly streamBlob: StreamBlobToWriter = (writer, signal) =>
        this.transport.streamAssetFromHost(writer, signal);

    async start(): Promise<SessionSnapshot> {
        this.emitState();
        await this.connection.connect();
        if (this.disposed) {
            throw new Error('Session cancelled');
        }
        return this.getSnapshot();
    }

    dispose(): Promise<void> {
        if (this.disposePromise) {
            return this.disposePromise;
        }
        this.disposed = true;
        this.awaitingApproval = false;
        this.disposePromise = this.runDispose();
        return this.disposePromise;
    }

    private async runDispose(): Promise<void> {
        this.localAssets.dispose();
        this.bridge.discardPreparedSessionPatch();
        this.clockSync.dispose();
        this.transport.dispose(this.connection.channels);
        this.files.clearPendingOpens();
        await this.connection.dispose();
        this.docs.dispose();
        await this.assetCache.cleanupSessionMirror();
        this.status = 'disconnected';
    }

    cleanupSyncOnQuit(): void {
        this.assetCache.cleanupSessionMirrorSync();
    }

    openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        return this.files.openFile(relativePath);
    }

    closeFile(relativePath: string): void {
        this.files.closeFile(relativePath);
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
        if (this.files.isOpening(normalized) || !this.docs.has(normalized)) {
            return;
        }
        this.docs.applyLocalRendererUpdate(normalized, update, kind);
    }

    updateDisplayName(rawName: string): void {
        if (!this.isConnected()) {
            return;
        }
        const clean = sanitizeDisplayName(rawName, '');
        if (!clean || clean === this.selfName) {
            return;
        }
        this.selfName = clean;
        this.peers = this.peers.map((p) =>
            p.id === this.selfId ? { ...p, name: clean } : p,
        );
        this.connection.channels?.sendControl({
            name: clean,
            type: 'renamePeer',
        });
        this.emitState();
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        const ch = this.connection.channels;
        if (!this.isConnected() || !ch) {
            return;
        }
        ch.sendControlBestEffort({
            cursor: sanitizeCursor(cursor),
            peerId: this.selfId,
            type: 'cursor',
        });
    }

    sendLiveControl(event: SessionControlApplyEvent): void {
        const ch = this.connection.channels;
        if (!this.isConnected() || !ch) {
            return;
        }
        const sanitized = sanitizeControlApplyEvent(event);
        if (!sanitized) {
            return;
        }
        if (isLiveControlApplyEvent(sanitized)) {
            ch.sendControlBestEffort({
                event: sanitized,
                type: 'controlApply',
            });
        } else {
            ch.sendControl({ event: sanitized, type: 'controlApply' });
        }
    }

    setControlLock(
        bufferPath: string,
        controlId: string,
        locked: boolean,
    ): void {
        const ch = this.connection.channels;
        if (
            !this.isConnected() ||
            !ch ||
            !controlId ||
            controlId.length > 512
        ) {
            return;
        }
        try {
            ch.sendControl({
                action: locked ? 'acquire' : 'release',
                bufferPath: normalizeRelativePath(bufferPath),
                controlId,
                type: 'controlLock',
            });
        } catch {
            // Ignore invalid buffer paths.
        }
    }

    saveFile(relativePath: string): Promise<{ savedContent: string }> {
        return this.files.saveFile(relativePath);
    }

    writeFileContent(
        relativePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        return this.files.writeFileContent(relativePath, content);
    }

    openSharedEditor(relativePath: string): Promise<void> {
        return requestEditorTabChange(this, 'openSharedEditor', relativePath);
    }

    createUntitledBuffer(content: string): Promise<{ path: string }> {
        return requestUntitledBuffer(this, content);
    }

    closeSharedEditor(relativePath: string): Promise<void> {
        return requestEditorTabChange(this, 'closeSharedEditor', relativePath);
    }

    promoteUntitled(
        untitledPath: string,
        filePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        return requestPromoteUntitled(this, untitledPath, filePath, content);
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
        return this.transport.sendRpc('controlCommit', {
            ...intent,
            bufferPath: normalizeRelativePath(intent.bufferPath),
        }) as Promise<ControlCommitResult>;
    }

    requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        accepted: readonly SessionNeededEdit[] = [],
    ): Promise<SessionPlaybackRunResult> {
        return this.transport.sendRpc(
            'playbackRun',
            {
                accepted,
                bufferPath: normalizeRelativePath(bufferPath),
                trigger,
            },
            // Starting from stopped may wait while guests download large assets;
            // cancellation or disconnect still rejects immediately.
            0,
        ) as Promise<SessionPlaybackRunResult>;
    }

    requestPlaybackStop(): Promise<SessionPlaybackCommand> {
        return this.transport.sendRpc(
            'playbackStop',
            {},
        ) as Promise<SessionPlaybackCommand>;
    }

    async cancelQueuedUpdate(): Promise<boolean> {
        const res = (await this.transport.sendRpc(
            'cancelQueuedUpdate',
            {},
        )) as { ok?: boolean } | null;
        return Boolean(res?.ok);
    }

    async cancelAssetSync(): Promise<boolean> {
        const localCancelled = this.localAssets.cancelLocal();
        const res = (await this.transport.sendRpc('cancelAssetSync', {})) as {
            ok?: boolean;
        } | null;
        return Boolean(res?.ok) || localCancelled;
    }

    async ensureAssetsForSource(source: string): Promise<void> {
        if (!this.manifestReady) {
            await this.waitForManifestReady();
        }
        const needed = this.assetCache.findReferencedEntries(source);
        if (needed.length === 0) {
            return;
        }
        await this.localAssets.ensureEntriesWithLocalBanner(needed);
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
        if (!this.assetCache.hasBlob(entry.sha256) && !this.assetSync) {
            await this.localAssets.ensureEntriesWithLocalBanner([entry]);
        }
        return this.assetCache.ensureAsset(entry, this.streamBlob);
    }

    private async waitForManifestReady(): Promise<void> {
        if (this.manifestReady || !this.isConnected()) {
            return;
        }
        if (!this.manifestWaitPromise) {
            this.manifestWaitPromise = this.transport
                .sendRpcBeforeSync('waitManifest', {}, 60_000)
                .then(() => {
                    this.manifestReady = true;
                })
                .catch((err) => {
                    console.warn('[session] waitManifest failed:', err);
                })
                .finally(() => {
                    this.manifestWaitPromise = null;
                });
        }
        await this.manifestWaitPromise;
    }
}
