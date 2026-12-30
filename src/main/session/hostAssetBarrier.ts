import { randomUUID } from 'node:crypto';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
    SessionPeerAssetProgress,
} from '../../shared/sessionTypes';
import type { ConnectedGuest } from './hostPeers';
import type { ControlMessage } from './protocolSchemas';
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
/**
 * How long a guest may send nothing at all before the host goes on without it.
 * A guest that is there pings every few seconds, also while it compiles.
 */
export const PEER_SILENT_MS = 10_000;
const STALL_CHECK_INTERVAL_MS = 1_000;
/** A check this late means the host itself was held up, or its clock was set. */
const LATE_CHECK_MS = 3_000;

export interface AssetBarrierResult {
    ready: boolean;
    error?: string;
}

/** A guest's progress report for the barrier's sync. */
export interface AssetProgressUpdate {
    syncId: string;
    bytesDone: number;
    bytesTotal: number;
    done: boolean;
    error?: string;
    /** How many of the run's assets the guest is downloading. */
    assetCount: number;
    /** `error` is the guest's own staged compile failing, not the shared assets. */
    prepareFailed?: boolean;
}

const isSilent = (
    { lastHeardMs }: ConnectedGuest,
    now: number,
    listeningSinceMs = 0,
): boolean => now - Math.max(lastHeardMs, listeningSinceMs) >= PEER_SILENT_MS;

interface ActiveBarrier {
    syncId: string;
    /** The most assets any guest is downloading. */
    assetCount: number;
    revealed: boolean;
    peers: Map<string, SessionPeerAssetProgress>;
    guests: Map<string, ConnectedGuest>;
    resolve: (result: AssetBarrierResult) => void;
    emitThrottle: ProgressThrottle<void>;
    lastHeardMs: Map<string, number>;
    lastCheckMs: number;
    /** What guests sent before this can still be unread. */
    listeningSinceMs: number;
    stallTimer: ReturnType<typeof setInterval> | null;
}

/**
 * Coordinates a pre-playback asset sync barrier on the Host whenever a patch
 * run references workspace assets with connected guests. Checks with every
 * guest first and only reveals the sync progress banner if at least one peer
 * actually lacks a cached copy (avoiding any flicker when assets are cached
 * everywhere), resolving once all participating guests have the patch's assets
 * and staged the patch (or disconnects/cancels cleanly without deadlocking).
 * A guest that reports nothing for `PEER_STALL_MS`, or sends nothing at all for
 * `PEER_SILENT_MS`, is dropped from the barrier and told to cancel, and the run
 * goes ahead without it, so one unresponsive guest never holds Play/Update for
 * the whole session; that guest compiles the patch when the run arrives. A
 * guest whose own staged compile fails is dropped the same way; only a failure
 * to fetch the shared assets fails the run.
 */
export class HostAssetBarrier {
    private active: ActiveBarrier | null = null;

    constructor(
        private readonly broadcastState: (
            state: SessionAssetSyncState | null,
        ) => void,
        /** Runs once a guest has done its part without a failure. */
        private readonly onPeerReady: (peerId: string) => void = () => {},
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
        source: string,
    ): Promise<AssetBarrierResult> {
        return this.start(guests, (syncId) => ({
            assets: [...assets],
            bufferPath,
            source,
            syncId,
            type: 'prepareAssets',
        }));
    }

    /** Has the guests download `assets` without staging a patch. */
    fetch(
        assets: readonly AssetManifestEntry[],
        guests: ReadonlyMap<string, ConnectedGuest>,
    ): Promise<AssetBarrierResult> {
        return this.start(guests, (syncId) => ({
            assets: [...assets],
            syncId,
            type: 'fetchAssets',
        }));
    }

    private start(
        guests: ReadonlyMap<string, ConnectedGuest>,
        messageFor: (syncId: string) => ControlMessage,
    ): Promise<AssetBarrierResult> {
        // The new prepare supersedes the old one on every guest, which keeps
        // the downloads the two share.
        if (this.active) {
            this.finishActive({ ready: false }, this.active.revealed, false);
        }
        const syncId = randomUUID();
        const peers = new Map<string, SessionPeerAssetProgress>();
        const participatingGuests = new Map<string, ConnectedGuest>();
        const lastHeardMs = new Map<string, number>();
        const startMs = Date.now();
        for (const [peerId, guest] of guests) {
            if (isSilent(guest, startMs)) {
                continue;
            }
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

        if (peers.size === 0) {
            return Promise.resolve({ ready: true });
        }

        return new Promise<AssetBarrierResult>((resolve) => {
            const barrier: ActiveBarrier = {
                assetCount: 0,
                emitThrottle: createProgressThrottle(() => {
                    if (this.active === barrier) {
                        this.broadcastState(this.buildSnapshot(barrier));
                    }
                }, PROGRESS_INTERVAL_MS),
                guests: participatingGuests,
                lastCheckMs: startMs,
                lastHeardMs,
                listeningSinceMs: 0,
                peers,
                resolve,
                revealed: false,
                stallTimer: null,
                syncId,
            };
            this.active = barrier;
            barrier.stallTimer = setInterval(
                () => this.dropStalledPeers(barrier),
                STALL_CHECK_INTERVAL_MS,
            );

            const message = messageFor(syncId);
            for (const guest of participatingGuests.values()) {
                guest.channels.sendControl(message);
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
            console.warn(
                `[session] starting without ${peer.name}, who could not prepare the patch:`,
                update.error,
            );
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
        } else if (update.done) {
            this.onPeerReady(peerId);
        }
        barrier.assetCount = Math.max(barrier.assetCount, update.assetCount);

        const justRevealed = !barrier.revealed && update.assetCount > 0;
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
        if (Math.abs(now - barrier.lastCheckMs) >= LATE_CHECK_MS) {
            barrier.listeningSinceMs = now;
        }
        barrier.lastCheckMs = now;
        let dropped = false;
        for (const [peerId, peer] of [...barrier.peers]) {
            const heard = Math.max(
                barrier.lastHeardMs.get(peerId) ?? now,
                barrier.listeningSinceMs,
            );
            const guest = barrier.guests.get(peerId);
            if (
                peer.done ||
                (now - heard < PEER_STALL_MS &&
                    !(guest && isSilent(guest, now, barrier.listeningSinceMs)))
            ) {
                continue;
            }
            guest?.channels.sendControl({
                syncId: barrier.syncId,
                type: 'cancelPrepareAssets',
            });
            console.warn(
                `[session] starting without ${peer.name}, who stopped responding`,
            );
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
            assetCount: barrier.assetCount,
            bytesDone,
            bytesTotal,
            peers,
            syncId: barrier.syncId,
        };
    }
}
