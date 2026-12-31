import type { QueuedTrigger } from '@modular/core';
import Hyperswarm from 'hyperswarm';
import type {
    ControlCommitResult,
    HostSessionOptions,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionNeededEdit,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SessionRole,
    SessionSnapshot,
    EditKind,
} from '../../shared/sessionTypes';
import { GuestSession } from './guestSession';
import { HostSession } from './hostSession';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { askForLocalNetwork } from './localNetworkPermission';
import { hostSeedFor } from './roomCode';
import type { SessionHostBridge } from './sessionTypesInternal';

export { normalizeRelativePath };
export type { SessionHostBridge };

type ActiveSession = HostSession | GuestSession;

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

function createSwarm(seed?: Uint8Array): Hyperswarm {
    const bootstrap = parseBootstrapEnv();
    if (!bootstrap) {
        askForLocalNetwork();
    }
    const swarm = new Hyperswarm({
        ...(bootstrap ? { bootstrap } : {}),
        ...(seed ? { seed } : {}),
    });
    swarm.on('error', (err) => {
        console.warn('[session] swarm error:', err);
    });
    return swarm;
}

/**
 * Facade managing the active multiplayer session (`HostSession` or `GuestSession`).
 *
 * Uses a serialized lifecycle queue + monotonic `lifecycleGen` so concurrent
 * host/join/leave/disconnect transitions can never race or clobber a newer session.
 */
export class SessionManager {
    private active: ActiveSession | null = null;
    /** Tracks the active or cleaning-up GuestSession so `will-quit` can still sweep its mirror. */
    private pendingGuestCleanup: GuestSession | null = null;
    private lastError: string | undefined;
    private lifecycleGen = 0;
    private lifecycleQueue: Promise<unknown> = Promise.resolve();
    private readonly installIdentity: string;

    constructor(private readonly bridge: SessionHostBridge) {
        this.installIdentity = bridge.getInstallIdentity();
    }

    private runLifecycle<T>(fn: () => Promise<T>): Promise<T> {
        const task = this.lifecycleQueue.then(fn, fn);
        this.lifecycleQueue = task.catch(() => {});
        return task;
    }

    private requireActive(): ActiveSession {
        if (!this.active) {
            throw new Error('No active session');
        }
        return this.active;
    }

    /** The hosted session, for what only the host does. */
    private requireHost(): HostSession {
        const active = this.requireActive();
        if (!(active instanceof HostSession)) {
            throw new Error('Only the host can do that in this session');
        }
        return active;
    }

    getSnapshot(): SessionSnapshot {
        if (this.active) {
            const snap = this.active.getSnapshot();
            return this.lastError ? { ...snap, error: this.lastError } : snap;
        }
        return {
            clockOffsetMs: 0,
            error: this.lastError,
            fileTree: [],
            hostName: null,
            peers: [],
            role: null,
            roomCode: null,
            selfId: null,
            selfName: '',
            status: 'disconnected',
            workspaceRoot: null,
        };
    }

    isConnected(): boolean {
        return this.active?.isConnected() ?? false;
    }

    isActive(): boolean {
        return this.active !== null;
    }

    getRole(): SessionRole | null {
        return this.active?.role ?? null;
    }

    getSessionWorkspaceRoot(): string | null {
        return this.active?.getWorkspaceRoot() ?? null;
    }

    getDocContent(relativePath: string): string | null {
        return this.active?.getDocContent(relativePath) ?? null;
    }

    getDocState(relativePath: string): Uint8Array | null {
        return this.active?.getDocState(relativePath) ?? null;
    }

    hostSession(options: HostSessionOptions): Promise<SessionSnapshot> {
        if (!this.bridge.getHostWorkspaceRoot()) {
            return Promise.reject(
                new Error(
                    'Open a workspace folder before hosting a multiplayer session',
                ),
            );
        }
        const gen = ++this.lifecycleGen;
        const prev = this.active;
        if (prev) {
            void prev.dispose().catch(() => {});
        }
        return this.runLifecycle(async () => {
            if (gen !== this.lifecycleGen) {
                throw new Error('Session cancelled');
            }
            await this.teardownActive(false);
            const workspaceRoot = this.bridge.getHostWorkspaceRoot();
            if (!workspaceRoot) {
                this.emitDisconnected();
                throw new Error(
                    'Open a workspace folder before hosting a multiplayer session',
                );
            }
            this.lastError = undefined;
            const host = new HostSession(
                this.bridge,
                (roomCode) =>
                    createSwarm(hostSeedFor(roomCode, this.installIdentity)),
                workspaceRoot,
                options,
            );
            this.active = host;
            try {
                return await host.start();
            } catch (err) {
                if (this.active === host && gen === this.lifecycleGen) {
                    this.active = null;
                    await host.dispose().catch(() => {});
                    this.bridge.onClockConfig(null);
                    this.lastError =
                        err instanceof Error ? err.message : String(err);
                    this.emitDisconnected();
                }
                throw err;
            }
        });
    }

    joinSession(options: JoinSessionOptions): Promise<SessionSnapshot> {
        const gen = ++this.lifecycleGen;
        const prev = this.active;
        if (prev) {
            void prev.dispose().catch(() => {});
        }
        return this.runLifecycle(async () => {
            if (gen !== this.lifecycleGen) {
                throw new Error('Session cancelled');
            }
            await this.teardownActive(false);
            this.lastError = undefined;
            const guest = new GuestSession(
                this.bridge,
                () => createSwarm(),
                (reason) => {
                    if (this.active === guest && gen === this.lifecycleGen) {
                        void this.leaveSession(reason);
                    }
                },
                options,
                this.installIdentity,
            );
            this.active = guest;
            this.pendingGuestCleanup = guest;
            try {
                return await guest.start();
            } catch (err) {
                if (this.active === guest && gen === this.lifecycleGen) {
                    this.active = null;
                    await guest.dispose().catch(() => {});
                    if (this.pendingGuestCleanup === guest) {
                        this.pendingGuestCleanup = null;
                    }
                    this.bridge.onClockConfig(null);
                    this.lastError =
                        err instanceof Error ? err.message : String(err);
                    this.emitDisconnected();
                }
                throw err;
            }
        });
    }

    leaveSession(reason?: string): Promise<void> {
        const gen = ++this.lifecycleGen;
        const current = this.active;
        if (current) {
            void current.dispose().catch(() => {});
        }
        return this.runLifecycle(async () => {
            if (gen !== this.lifecycleGen) {
                return;
            }
            this.lastError = reason;
            await this.teardownActive(true);
        });
    }

    private async teardownActive(emitIfActive: boolean): Promise<void> {
        const current = this.active;
        this.active = null;
        if (current) {
            await current.dispose().catch(() => {});
            if (this.pendingGuestCleanup === current) {
                this.pendingGuestCleanup = null;
            }
            this.bridge.onClockConfig(null);
            if (emitIfActive) {
                this.emitDisconnected();
            }
        }
    }

    private emitDisconnected(): void {
        this.bridge.onStateChange(this.getSnapshot());
        this.bridge.onWorkspaceTreeChanged?.();
    }

    cleanupSyncOnQuit(): void {
        this.pendingGuestCleanup?.cleanupSyncOnQuit();
        if (this.active instanceof GuestSession) {
            this.active.cleanupSyncOnQuit();
        }
    }

    // -------------------------------------------------------------------------
    // Delegated Session Operations
    // -------------------------------------------------------------------------

    approveJoinRequest(requestId: string): boolean {
        return this.active instanceof HostSession
            ? this.active.approveJoinRequest(requestId)
            : false;
    }

    denyJoinRequest(requestId: string): boolean {
        return this.active instanceof HostSession
            ? this.active.denyJoinRequest(requestId)
            : false;
    }

    openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        return Promise.resolve().then(() =>
            this.requireActive().openFile(relativePath),
        );
    }

    closeFile(relativePath: string): void {
        this.active?.closeFile(relativePath);
    }

    openSharedEditor(relativePath: string): Promise<void> {
        return Promise.resolve().then(() =>
            this.requireActive().openSharedEditor(relativePath),
        );
    }

    createUntitledBuffer(content: string): Promise<{ path: string }> {
        return Promise.resolve().then(() =>
            this.requireActive().createUntitledBuffer(content),
        );
    }

    /** Closes a tab for everyone; `discard` drops a file's unsaved edits. */
    closeSharedEditor(
        relativePath: string,
        discard: boolean,
    ): Promise<boolean> {
        return Promise.resolve().then(() =>
            this.requireHost().closeSharedEditor(relativePath, discard),
        );
    }

    /**
     * Asks the host to close a tab. Returns whether the host's user has to
     * decide, which they do when it has unsaved edits.
     */
    requestEditorClose(relativePath: string): Promise<boolean> {
        return Promise.resolve().then(() => {
            const active = this.requireActive();
            if (!(active instanceof GuestSession)) {
                throw new Error('Only a guest asks the host to close a tab');
            }
            return active.requestEditorClose(relativePath);
        });
    }

    declineClose(relativePath: string): void {
        if (this.active instanceof HostSession) {
            this.active.declineClose(relativePath);
        }
    }

    promoteUntitled(
        untitledPath: string,
        filePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        return Promise.resolve().then(() =>
            this.requireHost().promoteUntitled(untitledPath, filePath, content),
        );
    }

    /** Takes an edit, made the `kind` way, from the renderer. */
    applyLocalYjsUpdate(
        relativePath: string,
        update: Uint8Array,
        kind: EditKind,
    ): void {
        this.active?.applyLocalYjsUpdate(relativePath, update, kind);
    }

    syncHostFileFromDisk(relativePath: string, diskContent: string): void {
        if (this.active instanceof HostSession) {
            this.active.syncHostFileFromDisk(relativePath, diskContent);
        }
    }

    updateDisplayName(rawName: string): void {
        this.active?.updateDisplayName(rawName);
    }

    updateLocalCursor(cursor: RemoteCursorState | null): void {
        this.active?.updateLocalCursor(cursor);
    }

    saveFile(relativePath: string): Promise<{ savedContent: string }> {
        return Promise.resolve().then(() =>
            this.requireHost().saveFile(relativePath),
        );
    }

    writeFileContent(
        relativePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        return Promise.resolve().then(() =>
            this.requireHost().writeFileContent(relativePath, content),
        );
    }

    createFolder(relativePath: string): Promise<{ path: string }> {
        return Promise.resolve().then(() =>
            this.requireHost().createFolder(relativePath),
        );
    }

    renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        return Promise.resolve().then(() =>
            this.requireHost().renamePath(oldPath, newPath),
        );
    }

    deletePath(relativePath: string): Promise<void> {
        return Promise.resolve().then(() =>
            this.requireHost().deletePath(relativePath),
        );
    }

    commitControlIntent(
        intent: SemanticControlIntent,
    ): Promise<ControlCommitResult> {
        return Promise.resolve().then(() =>
            this.requireActive().commitControlIntent(intent),
        );
    }

    sendLiveControl(event: SessionControlApplyEvent): void {
        this.active?.sendLiveControl(event);
    }

    setControlLock(
        bufferPath: string,
        controlId: string,
        locked: boolean,
    ): void {
        this.active?.setControlLock(bufferPath, controlId, locked);
    }

    requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        accepted: readonly SessionNeededEdit[] = [],
    ): Promise<SessionPlaybackRunResult> {
        return Promise.resolve().then(() =>
            this.requireActive().requestPlaybackRun(
                bufferPath,
                trigger,
                accepted,
            ),
        );
    }

    requestPlaybackStop(): Promise<SessionPlaybackCommand> {
        return Promise.resolve().then(() =>
            this.requireActive().requestPlaybackStop(),
        );
    }

    /** Cancels the update that waits for its bar or beat, for everyone. */
    cancelQueuedUpdate(): Promise<boolean> {
        return Promise.resolve().then(() =>
            this.requireActive().cancelQueuedUpdate(),
        );
    }

    cancelAssetSync(): Promise<boolean> {
        return Promise.resolve().then(() =>
            this.active ? this.active.cancelAssetSync() : false,
        );
    }

    async ensureAssetsForSource(source: string): Promise<void> {
        if (this.active instanceof GuestSession) {
            await this.active.ensureAssetsForSource(source);
        }
    }

    async ensureAssetPath(relativePath: string): Promise<string | null> {
        if (this.active instanceof GuestSession) {
            return this.active.ensureAssetPath(relativePath);
        }
        return null;
    }

    /** Sends RPC `method` to the host; rejects unless this app is a session guest. */
    sendHostRpc(
        method: string,
        params: unknown,
        timeoutMs?: number,
    ): Promise<unknown> {
        return this.active instanceof GuestSession
            ? this.active.transport.sendRpc(method, params, timeoutMs)
            : Promise.reject(new Error('Not a session guest'));
    }

    /** On a host: tells every guest the history of `relativePath` gained records. */
    notifyHistoryChanged(relativePath: string): void {
        if (this.active instanceof HostSession) {
            this.active.historyChanged(relativePath);
        }
    }

    async refreshHostWorkspace(): Promise<void> {
        if (this.active instanceof HostSession) {
            await this.active.refreshWorkspace();
        }
    }
}
