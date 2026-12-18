import { randomUUID } from 'node:crypto';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
    SessionPeerAssetProgress,
} from '../../shared/sessionTypes';
import type { ConnectedGuest } from './hostPeers';

const PROGRESS_BROADCAST_INTERVAL_MS = 100;

export interface AssetBarrierResult {
    ready: boolean;
    error?: string;
}

interface ActiveBarrier {
    syncId: string;
    bufferPath: string;
    assetCount: number;
    transferAssetCount: number;
    revealed: boolean;
    peers: Map<string, SessionPeerAssetProgress>;
    guests: Map<string, ConnectedGuest>;
    resolve: (result: AssetBarrierResult) => void;
    lastEmitMs: number;
    throttleTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Coordinates a pre-playback asset sync barrier on the Host whenever a patch
 * run references workspace assets with connected guests. Checks with every
 * guest first and only reveals the sync progress banner if at least one peer
 * actually lacks a cached copy (avoiding any flicker when assets are cached
 * everywhere), resolving once all participating guests have cached & pre-warmed
 * the patch's assets (or disconnects/cancels cleanly without deadlocking).
 */
export class HostAssetBarrier {
    private active: ActiveBarrier | null = null;

    constructor(
        private readonly broadcastState: (
            state: SessionAssetSyncState | null,
        ) => void,
    ) {}

    isActive(): boolean {
        return this.active !== null;
    }

    getState(): SessionAssetSyncState | null {
        if (!this.active || !this.active.revealed) {
            return null;
        }
        return this.buildSnapshot(this.active);
    }

    prepare(
        bufferPath: string,
        assets: readonly AssetManifestEntry[],
        guests: ReadonlyMap<string, ConnectedGuest>,
        source?: string,
    ): Promise<AssetBarrierResult> {
        // Supersede any prior in-flight start barrier cleanly and tell guests to abort old transfers.
        if (this.active) {
            this.finishActive({ ready: false }, this.active.revealed, true);
        }
        if (
            guests.size === 0 ||
            (assets.length === 0 && source === undefined)
        ) {
            return Promise.resolve({ ready: true });
        }

        const syncId = randomUUID();
        const peers = new Map<string, SessionPeerAssetProgress>();
        const participatingGuests = new Map<string, ConnectedGuest>();
        for (const [peerId, guest] of guests) {
            participatingGuests.set(peerId, guest);
            peers.set(peerId, {
                bytesDone: 0,
                bytesTotal: 0,
                done: false,
                name: guest.peer.name,
                peerId,
            });
        }

        return new Promise<AssetBarrierResult>((resolve) => {
            const barrier: ActiveBarrier = {
                assetCount: assets.length,
                bufferPath,
                guests: participatingGuests,
                lastEmitMs: 0,
                peers,
                resolve,
                revealed: false,
                syncId,
                throttleTimer: null,
                transferAssetCount: 0,
            };
            this.active = barrier;

            const assetList = [...assets];
            for (const guest of participatingGuests.values()) {
                guest.channels.sendControl({
                    assets: assetList,
                    bufferPath,
                    ...(source !== undefined ? { source } : {}),
                    syncId,
                    type: 'prepareAssets',
                });
            }
        });
    }

    handlePeerProgress(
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
        const barrier = this.active;
        if (!barrier || barrier.syncId !== update.syncId) {
            return;
        }
        const peer = barrier.peers.get(peerId);
        if (!peer) {
            return;
        }
        const total = Math.max(peer.bytesTotal, update.bytesTotal);
        peer.bytesTotal = total;
        peer.bytesDone =
            update.done && !update.error
                ? total
                : Math.min(total, Math.max(peer.bytesDone, update.bytesDone));
        peer.done = update.done;
        if (update.error) {
            peer.error = update.error;
        }
        const peerNeedsTransfer =
            update.needsTransfer ?? (!update.done && total > 0);
        if (peerNeedsTransfer && update.assetCount !== undefined) {
            barrier.transferAssetCount = Math.max(
                barrier.transferAssetCount,
                update.assetCount,
            );
        }

        const justRevealed = !barrier.revealed && peerNeedsTransfer;
        if (justRevealed) {
            barrier.revealed = true;
        }

        if (this.allDone(barrier)) {
            const failed = this.firstError(barrier);
            if (failed) {
                this.finishActive(
                    {
                        error: `Asset sync failed for ${failed.name}: ${failed.error}`,
                        ready: false,
                    },
                    barrier.revealed,
                    false,
                );
                return;
            }
            this.finishActive({ ready: true }, barrier.revealed, false);
            return;
        }
        if (barrier.revealed) {
            this.scheduleEmit(barrier, justRevealed || update.done);
        }
    }

    handlePeerDisconnected(peerId: string): void {
        const barrier = this.active;
        if (!barrier || !barrier.peers.delete(peerId)) {
            return;
        }
        barrier.guests.delete(peerId);
        if (this.allDone(barrier)) {
            const failed = this.firstError(barrier);
            this.finishActive(
                failed
                    ? {
                          error: `Asset sync failed for ${failed.name}: ${failed.error}`,
                          ready: false,
                      }
                    : { ready: true },
                barrier.revealed,
                false,
            );
            return;
        }
        if (barrier.revealed) {
            this.scheduleEmit(barrier, true);
        }
    }

    cancel(): boolean {
        if (!this.active) {
            return false;
        }
        this.finishActive({ ready: false }, this.active.revealed, true);
        return true;
    }

    private firstError(
        barrier: ActiveBarrier,
    ): { name: string; error: string } | null {
        for (const peer of barrier.peers.values()) {
            if (peer.error) {
                return { error: peer.error, name: peer.name };
            }
        }
        return null;
    }

    private allDone(barrier: ActiveBarrier): boolean {
        for (const peer of barrier.peers.values()) {
            if (!peer.done) {
                return false;
            }
        }
        return true;
    }

    private finishActive(
        result: AssetBarrierResult,
        emitCleared: boolean,
        notifyGuestsCancel: boolean,
    ): void {
        const barrier = this.active;
        if (!barrier) {
            return;
        }
        this.active = null;
        if (barrier.throttleTimer) {
            clearTimeout(barrier.throttleTimer);
            barrier.throttleTimer = null;
        }
        if (notifyGuestsCancel) {
            for (const guest of barrier.guests.values()) {
                guest.channels.sendControl({
                    syncId: barrier.syncId,
                    type: 'cancelPrepareAssets',
                });
            }
        }
        if (emitCleared) {
            this.broadcastState(null);
        }
        barrier.resolve(result);
    }

    private scheduleEmit(barrier: ActiveBarrier, immediate: boolean): void {
        const now = Date.now();
        if (
            immediate ||
            now - barrier.lastEmitMs >= PROGRESS_BROADCAST_INTERVAL_MS
        ) {
            if (barrier.throttleTimer) {
                clearTimeout(barrier.throttleTimer);
                barrier.throttleTimer = null;
            }
            barrier.lastEmitMs = now;
            this.broadcastState(this.buildSnapshot(barrier));
            return;
        }
        if (barrier.throttleTimer) {
            return;
        }
        const delay = Math.max(
            10,
            PROGRESS_BROADCAST_INTERVAL_MS - (now - barrier.lastEmitMs),
        );
        barrier.throttleTimer = setTimeout(() => {
            barrier.throttleTimer = null;
            if (this.active !== barrier) {
                return;
            }
            barrier.lastEmitMs = Date.now();
            this.broadcastState(this.buildSnapshot(barrier));
        }, delay);
    }

    private buildSnapshot(barrier: ActiveBarrier): SessionAssetSyncState {
        let bytesDone = 0;
        let bytesTotal = 0;
        const peers: SessionPeerAssetProgress[] = [];
        for (const peer of barrier.peers.values()) {
            bytesDone += peer.bytesDone;
            bytesTotal += peer.bytesTotal;
            peers.push({ ...peer });
        }
        return {
            assetCount:
                barrier.transferAssetCount > 0
                    ? barrier.transferAssetCount
                    : barrier.assetCount,
            bufferPath: barrier.bufferPath,
            bytesDone,
            bytesTotal,
            peers,
            syncId: barrier.syncId,
        };
    }
}
