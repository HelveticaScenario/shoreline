import type { QueuedTrigger } from '@modular/core';
import Hyperswarm from 'hyperswarm';
import type {
    ControlCommitResult,
    HostSessionOptions,
    JoinSessionOptions,
    RemoteCursorState,
    SemanticControlIntent,
    SessionPlaybackCommand,
    SessionRole,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { GuestSession } from './guestSession';
import { HostSession } from './hostSession';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { SessionHostBridge } from './sessionTypesInternal';

export { normalizeRelativePath };
export type { SessionHostBridge };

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

function createSwarm(): Hyperswarm {
    const bootstrap = parseBootstrapEnv();
    const swarm = bootstrap ? new Hyperswarm({ bootstrap }) : new Hyperswarm();
    swarm.on('error', (err) => {
        console.warn('[session] swarm error:', err);
    });
    return swarm;
}

/**
 * Facade managing the active multiplayer session (`HostSession` or `GuestSession`).
 *
 * Serializes `hostSession`, `joinSession`, and `leaveSession` transitions behind
 * a single lifecycle queue so concurrent connect/cancel/leave calls can never
 * race or leak a swarm.
 */
export class SessionManager {
    private active: HostSession | GuestSession | null = null;
    private lastError: string | undefined;
    private lifecycleQueue: Promise<unknown> = Promise.resolve();

    constructor(private readonly bridge: SessionHostBridge) {}

    private runLifecycle<T>(fn: () => Promise<T>): Promise<T> {
        const task = this.lifecycleQueue.then(fn, fn);
        this.lifecycleQueue = task.catch(() => {});
        return task;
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
        return this.runLifecycle(async () => {
            await this.teardownActive(false);
            const workspaceRoot = this.bridge.getHostWorkspaceRoot();
            if (!workspaceRoot) {
                throw new Error(
                    'Open a workspace folder before hosting a multiplayer session',
                );
            }
            this.lastError = undefined;
            const host = new HostSession(
                this.bridge,
                createSwarm,
                workspaceRoot,
                options,
            );
            this.active = host;
            try {
                return await host.start();
            } catch (err) {
                if (this.active === host) {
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
        return this.runLifecycle(async () => {
            await this.teardownActive(false);
            this.lastError = undefined;
            const guest = new GuestSession(
                this.bridge,
                createSwarm,
                (reason) => {
                    this.lastError = reason;
                    void this.leaveSession(reason);
                },
                options,
            );
            this.active = guest;
            try {
                return await guest.start();
            } catch (err) {
                if (this.active === guest) {
                    this.active = null;
                    await guest.dispose().catch(() => {});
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
        // Detach and abort any active or in-flight session immediately so
        // `leaveSession` never waits on a 25s connect timeout or flashes a
        // synthetic "Session cancelled" error from the aborted start() promise.
        const current = this.active;
        this.active = null;
        this.lastError = reason;
        const disposePromise = current
            ? current.dispose().catch(() => {})
            : Promise.resolve();
        return this.runLifecycle(async () => {
            await disposePromise;
            if (current) {
                this.bridge.onClockConfig(null);
                this.emitDisconnected();
            } else {
                await this.teardownActive(true);
            }
        });
    }

    private async teardownActive(emitIfActive: boolean): Promise<void> {
        const current = this.active;
        this.active = null;
        if (current) {
            await current.dispose().catch(() => {});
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
        if (this.active instanceof GuestSession) {
            this.active.cleanupSyncOnQuit();
        }
    }

    // -------------------------------------------------------------------------
    // Delegated Session Operations
    // -------------------------------------------------------------------------

    openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.openFile(relativePath);
    }

    closeFile(relativePath: string): void {
        this.active?.closeFile(relativePath);
    }

    seedHostBuffer(
        relativePath: string,
        content: string,
        savedContent: string,
    ): void {
        if (this.active instanceof HostSession) {
            this.active.seedHostBuffer(relativePath, content, savedContent);
        }
    }

    applyLocalYjsUpdate(relativePath: string, update: Uint8Array): void {
        this.active?.applyLocalYjsUpdate(relativePath, update);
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
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.saveFile(relativePath);
    }

    writeFileContent(
        relativePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.writeFileContent(relativePath, content);
    }

    createFile(relativePath: string, content = ''): Promise<{ path: string }> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.createFile(relativePath, content);
    }

    createFolder(relativePath: string): Promise<{ path: string }> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.createFolder(relativePath);
    }

    renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.renamePath(oldPath, newPath);
    }

    deletePath(relativePath: string): Promise<void> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.deletePath(relativePath);
    }

    commitControlIntent(
        intent: SemanticControlIntent,
    ): Promise<ControlCommitResult> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.commitControlIntent(intent);
    }

    requestPlaybackRun(
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
    ): Promise<SessionPlaybackCommand> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return this.active.requestPlaybackRun(bufferPath, trigger, tempoMeta);
    }

    requestPlaybackStop(): Promise<SessionPlaybackCommand> {
        if (!this.active) {
            return Promise.reject(new Error('No active session'));
        }
        return Promise.resolve(this.active.requestPlaybackStop());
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

    async refreshHostWorkspace(): Promise<void> {
        if (this.active instanceof HostSession) {
            await this.active.refreshWorkspace();
        }
    }
}
