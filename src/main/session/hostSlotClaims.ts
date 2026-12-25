import type { ModuleSchema } from '@modular/core';
import { makeFacetId, type PatchDocumentTree } from '@shoreline/lang';
import { controlLockIdForCommitIntent } from '../../shared/controlLockIds';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { HostClaimStore } from './hostClaims';
import { HostControlLockStore } from './hostControlLocks';
import { HostFacetTracker } from './hostFacetTracker';
import type { HostPlaybackController } from './hostPlayback';
import { isSlotBroken } from './hostSlotTree';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { PendingOwners } from './pendingFacets';
import type { ControlMessage } from './protocolSchemas';
import type { DocTextMutation } from './docTextMutation';
import { remapMapKeys } from './sessionPathMaps';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostSlotClaimsDeps {
    docs: WorkspaceDocStore;
    playback: HostPlaybackController;
    broadcastControl: (msg: ControlMessage) => void;
    emitState: () => void;
    isDisposed: () => boolean;
    getSchemas: () => readonly ModuleSchema[] | undefined;
}

/**
 * The host's slot claims, control locks and the facet tracker that assigns
 * claims from edits, plus the broadcasts that keep peers in step.
 */
export class HostSlotClaims {
    private readonly claims = new HostClaimStore();
    private readonly controlLocks = new HostControlLockStore();
    private controlLockPruneTimer: ReturnType<typeof setInterval> | null = null;
    private readonly facetTracker: HostFacetTracker;
    /** Who owned the pending edits before each run the queued update holds. */
    private ownersBeforeRuns: PendingOwners[] = [];

    constructor(private readonly deps: HostSlotClaimsDeps) {
        this.facetTracker = new HostFacetTracker(deps.getSchemas);
    }

    getClaimsSnapshot() {
        return this.claims.getSnapshot();
    }

    getControlLocksSnapshot() {
        return this.controlLocks.getSnapshot();
    }

    broadcastClaims(): void {
        const claims = this.claims.getSnapshot();
        this.deps.broadcastControl({ claims, type: 'claims' });
        this.deps.emitState();
    }

    private broadcastControlLocks(): void {
        const controlLocks = this.controlLocks.getSnapshot();
        this.deps.broadcastControl({
            controlLocks,
            type: 'controlLocks',
        });
        this.deps.emitState();
        this.syncControlLockPruneTimer();
    }

    private syncControlLockPruneTimer(): void {
        const hasLocks = this.controlLocks.hasLocks();
        if (
            hasLocks &&
            !this.controlLockPruneTimer &&
            !this.deps.isDisposed()
        ) {
            this.controlLockPruneTimer = setInterval(() => {
                if (this.controlLocks.pruneExpired()) {
                    this.broadcastControlLocks();
                } else {
                    this.syncControlLockPruneTimer();
                }
            }, 3000);
        } else if (!hasLocks && this.controlLockPruneTimer) {
            clearInterval(this.controlLockPruneTimer);
            this.controlLockPruneTimer = null;
        }
    }

    /**
     * Whether `text` of `normalized` parses whole, every slot of it. True in a
     * buffer nobody hears: it runs whole, so nothing reads its edit history.
     */
    parsesWhole(normalized: string, text: string): boolean {
        return (
            !this.deps.playback.isHeard(normalized) ||
            !this.facetTracker.treeOf(normalized, text).slots.some(isSlotBroken)
        );
    }

    /** The live text of `normalized` parsed, reusing the last edit's tree. */
    treeOf(normalized: string, text: string): PatchDocumentTree {
        return this.facetTracker.treeOf(normalized, text);
    }

    /**
     * Attributes a text edit in a buffer being heard to its author. In one
     * about to give way to another buffer nobody is shown who, but a cancel
     * that keeps it playing needs to know.
     */
    handleTextMutation(mutation: DocTextMutation): void {
        const { playback } = this.deps;
        const isShown = playback.isPlayingBuffer(mutation.filePath);
        const changed = this.facetTracker.handleMutation(
            mutation,
            playback.getCommittedSlotSources(mutation.filePath),
            isShown ? this.claims : new HostClaimStore(),
        );
        if (isShown && changed) {
            this.broadcastClaims();
        }
    }

    /** Re-syncs claims after the committed sources of a buffer change. */
    syncCommitted(normalized: string): boolean {
        return this.facetTracker.onPlaybackCommitted(
            normalized,
            this.deps.docs.getContent(normalized),
            this.deps.playback.getCommittedSlotSources(normalized),
            this.claims,
        );
    }

    setControlLock(
        normalized: string,
        controlId: string,
        locked: boolean,
        senderId: string,
    ): void {
        const changed = locked
            ? this.controlLocks.acquire(normalized, controlId, senderId).changed
            : this.controlLocks.release(normalized, controlId, senderId);
        if (changed) {
            this.broadcastControlLocks();
        }
        this.syncControlLockPruneTimer();
    }

    /** Whether another peer's control lock blocks committing `intent`. */
    isCommitLocked(intent: SemanticControlIntent, senderId: string): boolean {
        const lockId = controlLockIdForCommitIntent(intent);
        if (!lockId) {
            return false;
        }
        try {
            const norm = normalizeRelativePath(intent.bufferPath);
            return this.controlLocks.isBlockedForPeer(norm, lockId, senderId);
        } catch {
            // Let the commit queue normalize/reject invalid paths.
            return false;
        }
    }

    isControlBlocked(
        bufferPath: string,
        lockId: string,
        senderId: string,
    ): boolean {
        return this.controlLocks.isBlockedForPeer(bufferPath, lockId, senderId);
    }

    /**
     * The pending edits a run from `senderId` leaves out: every other
     * performer's, and each missing slot that code which does not parse may
     * yet hold. An edit whose owner left is still theirs.
     */
    editsOfOthers(normalized: string, senderId: string): ReadonlySet<string> {
        const edits = this.claims.slotsClaimedByOthers(normalized, senderId);
        for (const slotId of this.facetTracker.unsettledMissing(
            normalized,
            this.deps.playback.getCommittedSlotSources(normalized),
        )) {
            edits.add(makeFacetId(slotId, 'delete'));
        }
        return edits;
    }

    /**
     * Settles claims once `normalized` plays: those of other buffers end, and
     * the edits that play stop being pending.
     */
    settleCommittedRun(normalized: string): void {
        const { playback } = this.deps;
        this.facetTracker.clearExcept([
            normalized,
            playback.getSoundingPath(),
            playback.getOwed()?.bufferPath ?? null,
        ]);
        const cleared = this.claims.clearExcept(normalized);
        const settled = this.syncCommitted(normalized);
        if (cleared || settled) {
            this.broadcastClaims();
        }
    }

    /** Notes who owns the pending edits, as a run is about to be committed. */
    noteOwnersBeforeRun(): void {
        if (!this.deps.playback.hasQueued()) {
            this.ownersBeforeRuns = [];
        }
        this.ownersBeforeRuns.push(this.facetTracker.captureOwners());
    }

    /**
     * Settles claims after a queued update is cancelled: its edits are
     * pending again for who made them, in the buffer that goes on playing and
     * the one that others' runs are about to switch to again.
     */
    settleCancelledRun(): void {
        const { docs, playback } = this.deps;
        const normalized = playback.getActiveBufferPath();
        if (normalized === null) {
            this.clearForStop();
            return;
        }
        const owed = playback.getOwed();
        const paths = owed ? [normalized, owed.bufferPath] : [normalized];
        for (const path of paths) {
            const text = docs.getContent(path);
            if (text !== null) {
                for (const owners of this.ownersBeforeRuns.toReversed()) {
                    this.facetTracker.restoreOwners(path, text, owners);
                }
            }
        }
        this.settleCommittedRun(normalized);
    }

    /** Forgets every edit and claim when playback stops. */
    clearForStop(): void {
        this.facetTracker.clearAll();
        if (this.claims.clearExcept(null)) {
            this.broadcastClaims();
        }
    }

    deleteFacets(normalized: string): void {
        this.facetTracker.deletePath(normalized);
    }

    deleteClaimsAndLocks(normalized: string): void {
        if (this.claims.deletePath(normalized)) {
            this.broadcastClaims();
        }
        if (this.controlLocks.deletePath(normalized)) {
            this.broadcastControlLocks();
        }
    }

    remapFacets(oldNorm: string, newNorm: string): void {
        this.facetTracker.remapPath(oldNorm, newNorm);
        for (const owners of this.ownersBeforeRuns) {
            remapMapKeys(owners, oldNorm, newNorm);
        }
    }

    remapClaimsAndLocks(oldNorm: string, newNorm: string): void {
        if (this.claims.remapPath(oldNorm, newNorm)) {
            this.broadcastClaims();
        }
        if (this.controlLocks.remapPath(oldNorm, newNorm)) {
            this.broadcastControlLocks();
        }
    }

    releaseLocksOf(peerId: string): void {
        if (this.controlLocks.releaseAllForPeer(peerId)) {
            this.broadcastControlLocks();
        }
    }

    dispose(): void {
        if (this.controlLockPruneTimer) {
            clearInterval(this.controlLockPruneTimer);
            this.controlLockPruneTimer = null;
        }
        this.controlLocks.clear();
        this.facetTracker.clearAll();
    }
}
