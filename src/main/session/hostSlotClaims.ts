import type { ModuleSchema } from '@modular/core';
import { belongsToSlot, type PatchDocumentTree } from '@shoreline/lang';
import { controlLockIdForCommitIntent } from '../../shared/controlLockIds';
import type {
    SemanticControlIntent,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import { HostClaimStore } from './hostClaims';
import { HostControlLockStore } from './hostControlLocks';
import { HostFacetTracker } from './hostFacetTracker';
import type { HostPlaybackController } from './hostPlayback';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { ControlMessage } from './protocolSchemas';
import type { DocTextMutation } from './docTextMutation';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostSlotClaimsDeps {
    docs: WorkspaceDocStore;
    playback: HostPlaybackController;
    broadcastControl: (msg: ControlMessage) => void;
    emitState: () => void;
    isDisposed: () => boolean;
    getSchemas: () => readonly ModuleSchema[] | undefined;
}

/** How a run in a playing buffer is scoped by the slot claims peers hold. */
export interface RunClaimScope {
    targetSlotIds?: string[];
    excludedClaimIds?: ReadonlySet<string>;
}

/**
 * The host's slot claims, control locks and the facet tracker that assigns
 * `auto` claims from edits, plus the broadcasts that keep peers in step.
 */
export class HostSlotClaims {
    private readonly claims = new HostClaimStore();
    private readonly controlLocks = new HostControlLockStore();
    private controlLockPruneTimer: ReturnType<typeof setInterval> | null = null;
    private readonly facetTracker: HostFacetTracker;
    private runCommitted:
        ((normalized: string, changed: string[]) => void) | null = null;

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

    private resolveRelPos(normalized: string) {
        return (rel: Uint8Array) =>
            this.deps.docs.resolveRelativePosition(normalized, rel);
    }

    /** Attributes a text edit in the playing buffer to facet claims. */
    handleTextMutation(mutation: DocTextMutation, selfId: string): void {
        const authorPeerId =
            mutation.authorKind === 'local-renderer'
                ? selfId
                : (mutation.authorPeerId ?? null);
        const committed = this.deps.playback.getCommittedSlotSources(
            mutation.filePath,
        );
        if (
            this.facetTracker.handleMutation(
                mutation,
                authorPeerId,
                committed,
                this.claims,
            )
        ) {
            this.broadcastClaims();
        }
    }

    /** Re-syncs facet claims after the committed sources of a buffer change. */
    syncCommitted(normalized: string): boolean {
        return this.facetTracker.onPlaybackCommitted(
            normalized,
            this.deps.docs.getContent(normalized),
            this.deps.playback.getCommittedSlotSources(normalized),
            this.claims,
            this.resolveRelPos(normalized),
        );
    }

    claimSlot(
        normalized: string,
        slotId: string,
        mode: 'auto' | 'explicit',
        takeover: boolean,
        senderId: string,
    ): SlotClaimResult {
        const result = this.claims.claim(
            normalized,
            slotId,
            senderId,
            mode,
            takeover,
        );
        if (result.ok && mode === 'explicit') {
            this.overrideFacetStamps(normalized, slotId, senderId);
        }
        if (result.changed) {
            this.broadcastClaims();
        }
        return { ok: result.ok, ownerPeerId: result.ownerPeerId };
    }

    releaseSlot(normalized: string, slotId: string, senderId: string): boolean {
        const changed = this.claims.release(normalized, slotId, senderId);
        if (changed) {
            this.overrideFacetStamps(normalized, slotId, null);
            this.broadcastClaims();
        }
        return changed;
    }

    private overrideFacetStamps(
        normalized: string,
        slotId: string,
        ownerPeerId: string | null,
    ): void {
        this.facetTracker.onClaimOverridden(
            normalized,
            slotId,
            ownerPeerId,
            this.deps.docs.getContent(normalized),
            this.deps.playback.getCommittedSlotSources(normalized),
            this.resolveRelPos(normalized),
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
     * Prunes claims for vanished slots and stale `auto` claims, then works out
     * how a run from `senderId` is scoped by the claims peers hold.
     */
    scopeRun(
        normalized: string,
        source: string,
        liveTree: PatchDocumentTree,
        playingThisBuffer: boolean,
        senderId: string,
    ): RunClaimScope {
        const committedSources = playingThisBuffer
            ? this.deps.playback.getCommittedSlotSources(normalized)
            : null;
        const keepSlotIds = new Set<string>([
            ...liveTree.slots.map((s) => s.id),
            ...(committedSources ? committedSources.keys() : []),
        ]);
        const hasBrokenSlots = liveTree.slots.some(
            (s) =>
                s.kind === 'broken' ||
                Boolean(s.broken) ||
                s.validity === 'syntax_error',
        );
        if (
            !hasBrokenSlots &&
            this.claims.pruneBufferSlots(normalized, keepSlotIds)
        ) {
            this.broadcastClaims();
        }
        if (
            playingThisBuffer &&
            this.facetTracker.onPlaybackCommitted(
                normalized,
                source,
                committedSources,
                this.claims,
                this.resolveRelPos(normalized),
            )
        ) {
            this.broadcastClaims();
        }
        if (!playingThisBuffer) {
            return {};
        }
        const claimedByOthers = this.claims.slotsClaimedByOthers(
            normalized,
            senderId,
        );
        // Host-authoritative default: if the sender holds claims in this
        // playing buffer, apply only their claimed edits; otherwise run
        // unscoped while protecting other peers' active claims.
        const mine = this.claims.claimedSlotsForPeer(normalized, senderId);
        if (mine.length > 0) {
            const unclaimedSettings = liveTree.slots
                .filter(
                    (s) =>
                        (s.kind === 'globalSetting' ||
                            s.kind === 'globalCall') &&
                        ![...claimedByOthers].some((cid) =>
                            belongsToSlot(cid, s.id),
                        ),
                )
                .map((s) => s.id);
            return {
                targetSlotIds: [...new Set([...mine, ...unclaimedSettings])],
            };
        }
        if (claimedByOthers.size > 0) {
            return { excludedClaimIds: claimedByOthers };
        }
        return {};
    }

    /**
     * Hears each run of a buffer's text once it settles, with the slots
     * whose committed text it changed; the host's song detaches those.
     */
    onRunCommitted(
        listener: (normalized: string, changed: string[]) => void,
    ): void {
        this.runCommitted = listener;
    }

    /**
     * Settles claims after a run commits: switching to a different playing
     * buffer clears stale facet stamps & auto claims left on prior buffers,
     * the sender's claims on slots that committed cleanly are released, and
     * the facet tracker's baseline syncs against the newly committed sources.
     * `changedSlotIds` are the slots whose committed text the run changed.
     */
    settleCommittedRun(
        normalized: string,
        playingThisBuffer: boolean,
        senderId: string,
        committedSlotIds: Iterable<string>,
        changedSlotIds: string[],
    ): void {
        let claimsChanged = false;
        if (!playingThisBuffer) {
            this.facetTracker.clearExcept(normalized);
            if (this.claims.clearAutoClaimsExcept(normalized)) {
                claimsChanged = true;
            }
        }
        const released = this.claims.releaseSlotsForPeer(
            normalized,
            senderId,
            committedSlotIds,
        );
        const prunedAfterCommit = this.syncCommitted(normalized);
        if (claimsChanged || released || prunedAfterCommit) {
            this.broadcastClaims();
        }
        this.runCommitted?.(normalized, changedSlotIds);
    }

    /** Clears every facet stamp and `auto` claim when playback stops. */
    clearForStop(): void {
        this.facetTracker.clearAll();
        if (this.claims.clearAutoClaims()) {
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
    }

    remapClaimsAndLocks(oldNorm: string, newNorm: string): void {
        if (this.claims.remapPath(oldNorm, newNorm)) {
            this.broadcastClaims();
        }
        if (this.controlLocks.remapPath(oldNorm, newNorm)) {
            this.broadcastControlLocks();
        }
    }

    onPeerDisconnected(peerId: string): void {
        this.facetTracker.onPeerDisconnected(peerId);
        if (this.claims.releaseAllForPeer(peerId)) {
            this.broadcastClaims();
        }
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
