import { randomUUID } from 'node:crypto';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionAssetSyncState,
    SessionClockState,
    SessionControlApplyEvent,
    SessionControlLocks,
    SessionPeer,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SessionSlotClaims,
    SessionSnapshot,
    SessionStatus,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import type { TempoMeta } from '../../shared/sessionAst';
import type { RunPlay } from '../../shared/auditionTypes';
import type { SongState } from '../../shared/song/songTypes';
import { isLiveControlApplyEvent } from '../../shared/liveControlSlotSync';
import { defaultClock, sanitizeCursor, sanitizeDisplayName } from './clockSync';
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
import { GuestTransport } from './guestTransport';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { sanitizeControlApplyEvent } from './protocolControlSchemas';
import { normalizeRoomCode } from './roomCode';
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
    song: SongState | undefined = undefined;
    clock: SessionClockState = defaultClock();
    manifestReady = false;
    disposed = false;

    readonly assetCache: GuestAssetCache;
    readonly docs: WorkspaceDocStore;
    readonly clockSync = new GuestClockSync();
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
    ) {
        this.roomCode = normalizeRoomCode(options.roomCode);
        this.selfName = sanitizeDisplayName(options.displayName, 'Guest');
        this.assetCache = new GuestAssetCache(
            this.bridge.cacheRoot,
            this.selfId,
        );
        this.docs = new WorkspaceDocStore({
            onNetworkUpdate: (filePath, update) => {
                const ch = this.connection.channels;
                if (ch) {
                    const payload = this.docs.encodeUpdateWire(update);
                    ch.sendYjs({ filePath, payload });
                }
            },
            onRendererUpdate: (filePath, update) => {
                this.bridge.onYjsUpdate({ filePath, update });
            },
        });
        this.transport = new GuestTransport(() =>
            this.isConnected() ? this.connection.channels : null,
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
            isAwaitingApproval: () => this.awaitingApproval,
            isConnected: () => this.status === 'connected',
            isDisposed: () => this.disposed,
            markHelloSent: () => this.clockSync.markHelloSent(),
            onAssetChunk: (msg) => this.transport.handleAssetChunk(msg),
            onControl: (msg) => handleGuestHostMessage(this, msg),
            onDisconnect: (reason) => this.onDisconnect(reason),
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
            transport: this.transport,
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
            assetSync: this.localAssets.effective(this.assetSync),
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
            role: 'guest',
            roomCode: this.roomCode,
            selfId: this.selfId,
            selfName: this.selfName,
            song: this.song,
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

    onPrepareAssets = (
        syncId: string,
        bufferPath: string,
        assets: readonly AssetManifestEntry[],
        source?: string,
    ): void => {
        this.localAssets.onPrepareAssets(syncId, bufferPath, assets, source);
    };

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
        this.bridge.discardPreparedSessionPatch?.();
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

    applyLocalYjsUpdate(relativePath: string, update: Uint8Array): void {
        if (!this.isConnected()) {
            return;
        }
        const normalized = normalizeRelativePath(relativePath);
        if (this.files.isOpening(normalized) || !this.docs.has(normalized)) {
            return;
        }
        this.docs.applyLocalRendererUpdate(normalized, update);
    }

    updateDisplayName(rawName: string): void {
        const ch = this.connection.channels;
        if (!this.isConnected() || !ch) {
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
        ch.sendControl({ name: clean, type: 'renamePeer' });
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

    claimSlot(
        bufferPath: string,
        slotId: string,
        mode: 'auto' | 'explicit' = 'explicit',
        takeover = true,
    ): Promise<SlotClaimResult> {
        return this.transport.sendRpc('claimSlot', {
            bufferPath: normalizeRelativePath(bufferPath),
            mode,
            slotId,
            takeover,
        }) as Promise<SlotClaimResult>;
    }

    async releaseSlot(bufferPath: string, slotId: string): Promise<boolean> {
        const res = (await this.transport.sendRpc('releaseSlot', {
            bufferPath: normalizeRelativePath(bufferPath),
            slotId,
        })) as { ok?: boolean } | null;
        return Boolean(res?.ok);
    }

    requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: TempoMeta,
        play?: RunPlay,
    ): Promise<SessionPlaybackRunResult> {
        return this.transport.sendRpc(
            'playbackRun',
            {
                bufferPath: normalizeRelativePath(bufferPath),
                play,
                tempoMeta,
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

    async cancelAssetSync(): Promise<boolean> {
        const localCancelled = this.localAssets.cancelLocal();
        const res = (await this.transport.sendRpc('cancelAssetSync', {})) as {
            ok?: boolean;
        } | null;
        return Boolean(res?.ok) || localCancelled;
    }

    async ensureAssetsForSource(
        source: string,
        filePath?: string,
    ): Promise<void> {
        if (!this.manifestReady) {
            await this.waitForManifestReady();
        }
        const needed = this.assetCache.findReferencedEntries(source);
        if (needed.length === 0) {
            return;
        }
        await this.localAssets.ensureEntriesWithLocalBanner(
            needed,
            filePath ?? 'patch',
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
        if (!this.assetCache.hasBlob(entry.sha256) && !this.assetSync) {
            await this.localAssets.ensureEntriesWithLocalBanner(
                [entry],
                entry.path,
            );
        }
        return this.assetCache.ensureAsset(entry, (writer) =>
            this.transport.streamAssetFromHost(writer),
        );
    }

    private async waitForManifestReady(): Promise<void> {
        if (this.manifestReady || !this.isConnected()) {
            return;
        }
        if (!this.manifestWaitPromise) {
            this.manifestWaitPromise = this.transport
                .sendRpc('waitManifest', {}, 60_000)
                .then((res) => {
                    const manifest = (
                        res as { manifest?: AssetManifestEntry[] }
                    )?.manifest;
                    if (Array.isArray(manifest)) {
                        this.assetCache.updateManifest(manifest);
                    }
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
