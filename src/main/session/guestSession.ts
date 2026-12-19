import { randomUUID } from 'node:crypto';
import type { QueuedTrigger } from '@modular/core';
import type Hyperswarm from 'hyperswarm';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    JoinSessionOptions,
    PlaybackRunScope,
    RemoteCursorState,
    SemanticControlIntent,
    SessionAssetSyncState,
    SessionClockState,
    SessionControlApplyEvent,
    SessionControlLocks,
    SessionPeer,
    SessionPlaybackCommand,
    SessionSlotClaims,
    SessionSnapshot,
    SessionStatus,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import { defaultClock, sanitizeCursor, sanitizeDisplayName } from './clockSync';
import { GuestAssetCache } from './guestAssetCache';
import { GuestClockSync } from './guestClockSync';
import { GuestConnection } from './guestConnection';
import {
    handleGuestHostMessage,
    type GuestMessageContext,
    type GuestWelcomeWaiter,
} from './guestControlHandler';
import { GuestFileClient } from './guestFileClient';
import { GuestTransport } from './guestTransport';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { SessionControlApplySchema } from './protocolControlSchemas';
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
    private localAssetSync: SessionAssetSyncState | null = null;
    private localEnsureAc: AbortController | null = null;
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
    readonly transport: GuestTransport;
    private readonly connection: GuestConnection;
    private readonly files: GuestFileClient;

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
    }

    get welcomeWaiter(): GuestWelcomeWaiter | null {
        return this.connection.welcomeWaiter;
    }

    set welcomeWaiter(value: GuestWelcomeWaiter | null) {
        this.connection.welcomeWaiter = value;
    }

    private getEffectiveAssetSync(): SessionAssetSyncState | null {
        if (this.assetSync) {
            if (
                this.localAssetSync &&
                this.localAssetSync.syncId === this.assetSync.syncId &&
                this.assetSync.peers.length === 1 &&
                this.assetSync.peers[0].peerId === this.selfId &&
                this.localAssetSync.bytesDone > this.assetSync.bytesDone
            ) {
                const bytesDone = Math.min(
                    this.assetSync.bytesTotal,
                    this.localAssetSync.bytesDone,
                );
                return {
                    ...this.assetSync,
                    bytesDone,
                    peers: [
                        {
                            ...this.assetSync.peers[0],
                            bytesDone,
                        },
                    ],
                };
            }
            return this.assetSync;
        }
        return this.localAssetSync;
    }

    getSnapshot(): SessionSnapshot {
        return {
            assetSync: this.getEffectiveAssetSync(),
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

    private activePrepare: { syncId: string; ac: AbortController } | null =
        null;

    onCancelPrepareAssets = (syncId: string): void => {
        if (this.activePrepare && this.activePrepare.syncId === syncId) {
            this.activePrepare.ac.abort();
            this.activePrepare = null;
        }
        if (this.localAssetSync?.syncId === syncId) {
            this.localAssetSync = null;
            this.emitState();
        }
        this.bridge.discardPreparedSessionPatch?.();
    };

    onPrepareAssets = (
        syncId: string,
        bufferPath: string,
        assets: readonly AssetManifestEntry[],
        source?: string,
    ): void => {
        if (this.activePrepare) {
            this.activePrepare.ac.abort();
        }
        this.bridge.discardPreparedSessionPatch?.();
        const ac = new AbortController();
        this.activePrepare = { ac, syncId };

        const missing: AssetManifestEntry[] = [];
        const cached: AssetManifestEntry[] = [];
        for (const entry of assets) {
            if (this.assetCache.hasBlob(entry.sha256)) {
                cached.push(entry);
            } else {
                missing.push(entry);
            }
        }
        const needsTransfer = missing.length > 0;
        const missingBytes = missing.reduce(
            (sum, entry) => sum + Math.max(0, entry.size),
            0,
        );

        let lastSentMs = 0;
        let progressTimer: ReturnType<typeof setTimeout> | null = null;
        let pendingProgress: {
            bytesDone: number;
            bytesTotal: number;
        } | null = null;

        const clearProgressTimer = () => {
            if (progressTimer !== null) {
                clearTimeout(progressTimer);
                progressTimer = null;
            }
            pendingProgress = null;
        };

        const updateLocalSync = (
            bytesDone: number,
            bytesTotal: number,
            done: boolean,
            error?: string,
        ) => {
            if (!needsTransfer) {
                return;
            }
            if (done) {
                if (this.localAssetSync?.syncId === syncId) {
                    this.localAssetSync = null;
                    this.emitState();
                }
                return;
            }
            this.localAssetSync = {
                assetCount: missing.length,
                bufferPath,
                bytesDone: Math.min(bytesTotal, Math.max(0, bytesDone)),
                bytesTotal: Math.max(0, bytesTotal),
                peers: [
                    {
                        bytesDone: Math.min(bytesTotal, Math.max(0, bytesDone)),
                        bytesTotal: Math.max(0, bytesTotal),
                        done: false,
                        ...(error ? { error: error.slice(0, 512) } : {}),
                        name: this.selfName,
                        peerId: this.selfId,
                    },
                ],
                syncId,
            };
            this.emitState();
        };

        const flushSendProgress = (
            bytesDone: number,
            bytesTotal: number,
            done: boolean,
            error?: string,
        ) => {
            if (this.disposed || ac.signal.aborted) {
                return;
            }
            lastSentMs = Date.now();
            updateLocalSync(bytesDone, bytesTotal, done, error);
            this.connection.channels?.sendControl({
                assetCount: missing.length,
                bytesDone,
                bytesTotal,
                done,
                ...(error ? { error: error.slice(0, 512) } : {}),
                needsTransfer,
                syncId,
                type: 'assetSyncProgress',
            });
        };

        const sendProgress = (
            bytesDone: number,
            bytesTotal: number,
            done: boolean,
            error?: string,
            force = false,
        ) => {
            if (this.disposed || ac.signal.aborted) {
                clearProgressTimer();
                return;
            }
            if (done || force) {
                clearProgressTimer();
                flushSendProgress(bytesDone, bytesTotal, done, error);
                return;
            }
            const elapsed = Date.now() - lastSentMs;
            if (elapsed >= 100 && progressTimer === null) {
                flushSendProgress(bytesDone, bytesTotal, false);
                return;
            }
            pendingProgress = { bytesDone, bytesTotal };
            if (progressTimer === null) {
                const wait = Math.max(10, 100 - elapsed);
                progressTimer = setTimeout(() => {
                    progressTimer = null;
                    const latest = pendingProgress;
                    pendingProgress = null;
                    if (latest && !this.disposed && !ac.signal.aborted) {
                        flushSendProgress(
                            latest.bytesDone,
                            latest.bytesTotal,
                            false,
                        );
                    }
                }, wait);
            }
        };

        ac.signal.addEventListener(
            'abort',
            () => {
                clearProgressTimer();
                if (this.localAssetSync?.syncId === syncId) {
                    this.localAssetSync = null;
                    this.emitState();
                }
            },
            { once: true },
        );

        if (needsTransfer) {
            sendProgress(0, missingBytes, false, undefined, true);
        }

        const streamBlob = (
            writer: import('./assetBlobWriter').AssetBlobWriter,
            onChunkBytes: (bytes: number) => void,
            signal?: AbortSignal,
        ) => this.transport.streamAssetFromHost(writer, onChunkBytes, signal);

        void (async () => {
            const [missingRes, cachedRes] = await Promise.all([
                needsTransfer
                    ? this.assetCache.ensureAssetsWithProgress(
                          missing,
                          streamBlob,
                          (bytesDone, bytesTotal) => {
                              sendProgress(bytesDone, bytesTotal, false);
                          },
                          ac.signal,
                      )
                    : Promise.resolve({
                          bytesDone: 0,
                          bytesTotal: 0,
                          error: undefined as string | undefined,
                      }),
                cached.length > 0
                    ? this.assetCache.ensureAssetsWithProgress(
                          cached,
                          streamBlob,
                          undefined,
                          ac.signal,
                      )
                    : Promise.resolve({
                          bytesDone: 0,
                          bytesTotal: 0,
                          error: undefined as string | undefined,
                      }),
            ]);
            const error = missingRes.error ?? cachedRes.error;
            if (!error && !this.disposed && !ac.signal.aborted) {
                if (needsTransfer) {
                    sendProgress(
                        missingRes.bytesDone,
                        missingRes.bytesTotal,
                        false,
                        undefined,
                        true,
                    );
                }
                if (this.bridge.prewarmAsset) {
                    for (const entry of assets) {
                        if (this.disposed || ac.signal.aborted) {
                            return;
                        }
                        await this.bridge.prewarmAsset(entry);
                        await new Promise<void>((resolve) =>
                            setImmediate(resolve),
                        );
                    }
                }
                if (
                    source !== undefined &&
                    this.bridge.prepareSessionPatch &&
                    !this.disposed &&
                    !ac.signal.aborted
                ) {
                    await this.bridge.prepareSessionPatch(
                        bufferPath,
                        source,
                        ac.signal,
                    );
                }
            }
            if (this.activePrepare?.ac === ac) {
                this.activePrepare = null;
            }
            clearProgressTimer();
            sendProgress(
                missingRes.bytesDone,
                missingRes.bytesTotal,
                true,
                error,
            );
        })().catch((err) => {
            if (this.activePrepare?.ac === ac) {
                this.activePrepare = null;
            }
            clearProgressTimer();
            const msg = err instanceof Error ? err.message : String(err);
            sendProgress(0, missingBytes, true, msg);
        });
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
        if (this.activePrepare) {
            this.activePrepare.ac.abort();
            this.activePrepare = null;
        }
        if (this.localEnsureAc) {
            this.localEnsureAc.abort();
            this.localEnsureAc = null;
        }
        this.localAssetSync = null;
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
        try {
            const bufferPath = normalizeRelativePath(event.bufferPath);
            const parsed = SessionControlApplySchema.safeParse({
                ...event,
                bufferPath,
            });
            if (!parsed.success) {
                return;
            }
            const isLive =
                (parsed.data.kind === 'slider' ||
                    parsed.data.kind === 'mixer' ||
                    parsed.data.kind === 'inlinePanel') &&
                parsed.data.live === true;
            if (isLive) {
                ch.sendControlBestEffort({
                    event: parsed.data,
                    type: 'controlApply',
                });
            } else {
                ch.sendControl({
                    event: parsed.data,
                    type: 'controlApply',
                });
            }
        } catch {
            // Ignore invalid buffer paths.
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

    private applyOpenEditorsReply(reply: {
        openEditors?: string[];
        openEditorsRev?: number;
    }): void {
        if (
            reply.openEditors &&
            (reply.openEditorsRev === undefined ||
                reply.openEditorsRev > this.openEditorsRev)
        ) {
            if (reply.openEditorsRev !== undefined) {
                this.openEditorsRev = reply.openEditorsRev;
            }
            this.openEditors = [...reply.openEditors];
            this.emitState();
        }
    }

    async openSharedEditor(relativePath: string): Promise<void> {
        const res = (await this.transport.sendRpc('openSharedEditor', {
            path: normalizeRelativePath(relativePath),
        })) as { openEditors?: string[]; openEditorsRev?: number } | null;
        if (res) {
            this.applyOpenEditorsReply(res);
        }
    }

    async createUntitledBuffer(content: string): Promise<{ path: string }> {
        const res = (await this.transport.sendRpc('createUntitled', {
            content,
        })) as {
            path: string;
            openEditors?: string[];
            openEditorsRev?: number;
        };
        // Seed local Y.Doc immediately (Host also pushed SyncStep2 & subscribed openFiles)
        // so the creator can start typing without losing initial keystrokes.
        this.docs.ensureDoc(res.path, content);
        this.applyOpenEditorsReply(res);
        return { path: res.path };
    }

    async closeSharedEditor(relativePath: string): Promise<void> {
        const res = (await this.transport.sendRpc('closeSharedEditor', {
            path: normalizeRelativePath(relativePath),
        })) as { openEditors?: string[]; openEditorsRev?: number } | null;
        if (res) {
            this.applyOpenEditorsReply(res);
        }
    }

    async promoteUntitled(
        untitledPath: string,
        filePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        const res = (await this.transport.sendRpc('promoteUntitled', {
            content,
            filePath: normalizeRelativePath(filePath),
            untitledPath: normalizeRelativePath(untitledPath),
        })) as { path: string; savedContent: string };
        this.docs.rename(normalizeRelativePath(untitledPath), res.path);
        this.docs.markSaved(res.path, res.savedContent);
        return res;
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
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        scope?: PlaybackRunScope,
    ): Promise<SessionPlaybackCommand> {
        return this.transport.sendRpc(
            'playbackRun',
            {
                bufferPath: normalizeRelativePath(bufferPath),
                ...(scope ? { scope } : {}),
                tempoMeta,
                trigger,
            },
            // Starting from stopped may wait while guests download large assets;
            // cancellation or disconnect still rejects immediately.
            0,
        ) as Promise<SessionPlaybackCommand>;
    }

    requestPlaybackStop(): Promise<SessionPlaybackCommand> {
        return this.transport.sendRpc(
            'playbackStop',
            {},
        ) as Promise<SessionPlaybackCommand>;
    }

    async cancelAssetSync(): Promise<boolean> {
        let localCancelled = false;
        if (this.localEnsureAc) {
            this.localEnsureAc.abort();
            this.localEnsureAc = null;
            localCancelled = true;
            if (this.localAssetSync) {
                this.localAssetSync = null;
                this.emitState();
            }
        }
        const res = (await this.transport.sendRpc('cancelAssetSync', {})) as {
            ok?: boolean;
        } | null;
        return Boolean(res?.ok) || localCancelled;
    }

    private async ensureEntriesWithLocalBanner(
        entries: readonly AssetManifestEntry[],
        labelPath: string,
    ): Promise<void> {
        const missing: AssetManifestEntry[] = [];
        const cached: AssetManifestEntry[] = [];
        for (const entry of entries) {
            if (this.assetCache.hasBlob(entry.sha256)) {
                cached.push(entry);
            } else {
                missing.push(entry);
            }
        }
        const streamBlob = (
            writer: import('./assetBlobWriter').AssetBlobWriter,
            onChunkBytes: (bytes: number) => void,
            signal?: AbortSignal,
        ) => this.transport.streamAssetFromHost(writer, onChunkBytes, signal);

        if (missing.length === 0) {
            await this.assetCache.ensureAssetsWithProgress(cached, streamBlob);
            return;
        }

        const syncId = `local:${randomUUID()}`;
        const ac = new AbortController();
        this.localEnsureAc = ac;
        let lastEmitMs = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let pending: { bytesDone: number; bytesTotal: number } | null = null;

        const clearTimer = () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            pending = null;
        };

        const emitLocal = (bytesDone: number, bytesTotal: number) => {
            if (this.disposed || ac.signal.aborted) {
                return;
            }
            lastEmitMs = Date.now();
            this.localAssetSync = {
                assetCount: missing.length,
                bufferPath: labelPath,
                bytesDone: Math.min(bytesTotal, Math.max(0, bytesDone)),
                bytesTotal: Math.max(0, bytesTotal),
                peers: [
                    {
                        bytesDone: Math.min(bytesTotal, Math.max(0, bytesDone)),
                        bytesTotal: Math.max(0, bytesTotal),
                        done: false,
                        name: this.selfName,
                        peerId: this.selfId,
                    },
                ],
                syncId,
            };
            this.emitState();
        };

        const onProgress = (bytesDone: number, bytesTotal: number) => {
            if (this.disposed || ac.signal.aborted) {
                clearTimer();
                return;
            }
            const elapsed = Date.now() - lastEmitMs;
            if (elapsed >= 100 && timer === null) {
                emitLocal(bytesDone, bytesTotal);
                return;
            }
            pending = { bytesDone, bytesTotal };
            if (timer === null) {
                timer = setTimeout(
                    () => {
                        timer = null;
                        const next = pending;
                        pending = null;
                        if (next && !this.disposed && !ac.signal.aborted) {
                            emitLocal(next.bytesDone, next.bytesTotal);
                        }
                    },
                    Math.max(10, 100 - elapsed),
                );
            }
        };

        const missingBytes = missing.reduce(
            (sum, entry) => sum + Math.max(0, entry.size),
            0,
        );
        emitLocal(0, missingBytes);

        try {
            const [missingRes, cachedRes] = await Promise.all([
                this.assetCache.ensureAssetsWithProgress(
                    missing,
                    streamBlob,
                    onProgress,
                    ac.signal,
                ),
                cached.length > 0
                    ? this.assetCache.ensureAssetsWithProgress(
                          cached,
                          streamBlob,
                          undefined,
                          ac.signal,
                      )
                    : Promise.resolve({
                          bytesDone: 0,
                          bytesTotal: 0,
                          error: undefined as string | undefined,
                      }),
            ]);
            const err = missingRes.error ?? cachedRes.error;
            if (ac.signal.aborted) {
                throw new Error('Asset sync cancelled');
            }
            if (err) {
                throw new Error(err);
            }
        } finally {
            clearTimer();
            if (this.localEnsureAc === ac) {
                this.localEnsureAc = null;
            }
            if (this.localAssetSync?.syncId === syncId) {
                this.localAssetSync = null;
                this.emitState();
            }
        }
    }

    async ensureAssetsForSource(
        source: string,
        filePath?: string,
    ): Promise<void> {
        if (!this.manifestReady) {
            await this.waitForManifestReady();
        }
        const needed = this.assetCache.findReferencedEntries(source, filePath);
        if (needed.length === 0) {
            return;
        }
        await this.ensureEntriesWithLocalBanner(needed, filePath ?? 'patch');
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
            await this.ensureEntriesWithLocalBanner([entry], entry.path);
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
