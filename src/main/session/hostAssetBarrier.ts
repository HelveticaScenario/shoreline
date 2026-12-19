import { randomUUID } from 'node:crypto';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
    SessionPeerAssetProgress,
} from '../../shared/sessionTypes';
import type { ConnectedGuest } from './hostPeers';
import {
    createProgressThrottle,
    PROGRESS_INTERVAL_MS,
    type ProgressThrottle,
} from './progressThrottle';

/**
 * How long a guest may go without reporting before the barrier stops waiting
 * for it. A guest reports throughout a transfer but compiles silently, and its
 * compile can wait 30 s for a language server and then retry once.
 */
export const PEER_STALL_MS = 75_000;
const STALL_CHECK_INTERVAL_MS = 1_000;

export interface AssetBarrierResult {
    ready: boolean;
    error?: string;
    /** Names of guests dropped from the barrier for going silent. */
    stalledPeers?: string[];
    /** Names of guests dropped because their own prewarm or staged compile failed. */
    unpreparedPeers?: string[];
}

/** A guest's progress report for the barrier's sync. */
export interface AssetProgressUpdate {
    syncId: string;
    bytesDone: number;
    bytesTotal: number;
    done: boolean;
    error?: string;
    needsTransfer?: boolean;
    assetCount?: number;
    /** `error` is the guest's own prewarm or staged compile failing, not the shared assets. */
    prepareFailed?: boolean;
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
    emitThrottle: ProgressThrottle<void>;
    lastHeardMs: Map<string, number>;
    stalledPeers: string[];
    unpreparedPeers: string[];
    stallTimer: ReturnType<typeof setInterval> | null;
}

/**
 * Coordinates a pre-playback asset sync barrier on the Host whenever a patch
 * run references workspace assets with connected guests. Checks with every
 * guest first and only reveals the sync progress banner if at least one peer
 * actually lacks a cached copy (avoiding any flicker when assets are cached
 * everywhere), resolving once all participating guests have cached & pre-warmed
 * the patch's assets (or disconnects/cancels cleanly without deadlocking).
 * A guest silent for `PEER_STALL_MS` is dropped from the barrier and told to
 * cancel, and the run goes ahead without it, so one unresponsive guest never
 * holds Play/Update for the whole session; that guest compiles the patch when
 * the run arrives, and the result names it. A guest whose own prewarm or
 * staged compile fails is dropped the same way; only a failure to fetch the
 * shared assets fails the run.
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
        const lastHeardMs = new Map<string, number>();
        const startMs = Date.now();
        for (const [peerId, guest] of guests) {
            lastHeardMs.set(peerId, startMs);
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
                emitThrottle: createProgressThrottle(() => {
                    if (this.active === barrier) {
                        this.broadcastState(this.buildSnapshot(barrier));
                    }
                }, PROGRESS_INTERVAL_MS),
                bufferPath,
                guests: participatingGuests,
                lastHeardMs,
                peers,
                resolve,
                revealed: false,
                stallTimer: null,
                stalledPeers: [],
                syncId,
                unpreparedPeers: [],
                transferAssetCount: 0,
            };
            this.active = barrier;
            barrier.stallTimer = setInterval(
                () => this.dropStalledPeers(barrier),
                STALL_CHECK_INTERVAL_MS,
            );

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

    handlePeerProgress(peerId: string, update: AssetProgressUpdate): void {
        const barrier = this.active;
        if (!barrier || barrier.syncId !== update.syncId) {
            return;
        }
        const peer = barrier.peers.get(peerId);
        if (!peer) {
            return;
        }
        barrier.lastHeardMs.set(peerId, Date.now());
        if (update.done && update.prepareFailed) {
            barrier.unpreparedPeers.push(peer.name);
            this.removePeer(barrier, peerId);
            if (!this.finishIfAllDone(barrier) && barrier.revealed) {
                this.scheduleEmit(barrier, true);
            }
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

        if (this.finishIfAllDone(barrier)) {
            return;
        }
        if (barrier.revealed) {
            this.scheduleEmit(barrier, justRevealed || update.done);
        }
    }

    handlePeerDisconnected(peerId: string): void {
        const barrier = this.active;
        if (!barrier || !this.removePeer(barrier, peerId)) {
            return;
        }
        if (this.finishIfAllDone(barrier)) {
            return;
        }
        if (barrier.revealed) {
            this.scheduleEmit(barrier, true);
        }
    }

    private dropStalledPeers(barrier: ActiveBarrier): void {
        if (this.active !== barrier) {
            return;
        }
        const now = Date.now();
        let dropped = false;
        for (const [peerId, peer] of [...barrier.peers]) {
            const heard = barrier.lastHeardMs.get(peerId) ?? now;
            if (peer.done || now - heard < PEER_STALL_MS) {
                continue;
            }
            barrier.guests.get(peerId)?.channels.sendControl({
                syncId: barrier.syncId,
                type: 'cancelPrepareAssets',
            });
            barrier.stalledPeers.push(peer.name);
            this.removePeer(barrier, peerId);
            dropped = true;
        }
        if (!dropped || this.finishIfAllDone(barrier)) {
            return;
        }
        if (barrier.revealed) {
            this.scheduleEmit(barrier, true);
        }
    }

    private removePeer(barrier: ActiveBarrier, peerId: string): boolean {
        if (!barrier.peers.delete(peerId)) {
            return false;
        }
        barrier.guests.delete(peerId);
        barrier.lastHeardMs.delete(peerId);
        return true;
    }

    private finishIfAllDone(barrier: ActiveBarrier): boolean {
        if (!this.allDone(barrier)) {
            return false;
        }
        const failed = this.firstError(barrier);
        const droppedPeers = {
            ...(barrier.stalledPeers.length > 0
                ? { stalledPeers: [...barrier.stalledPeers] }
                : {}),
            ...(barrier.unpreparedPeers.length > 0
                ? { unpreparedPeers: [...barrier.unpreparedPeers] }
                : {}),
        };
        this.finishActive(
            failed
                ? {
                      error: `Asset sync failed for ${failed.name}: ${failed.error}`,
                      ready: false,
                      ...droppedPeers,
                  }
                : { ready: true, ...droppedPeers },
            barrier.revealed,
            false,
        );
        return true;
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
        if (barrier.stallTimer) {
            clearInterval(barrier.stallTimer);
            barrier.stallTimer = null;
        }
        barrier.emitThrottle.cancel();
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
        if (immediate) {
            barrier.emitThrottle.flush();
        } else {
            barrier.emitThrottle.push();
        }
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
