import type { ModuleSchema } from '@modular/core';
import type { FacetParamResolver } from '@shoreline/lang';
import { controlLockIdForCommitIntent } from '../../shared/controlLockIds';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { HostClaimStore } from './hostClaims';
import { HostControlLockStore } from './hostControlLocks';
import type { HostPlaybackController } from './hostPlayback';
import type { AskedRun } from './hostUpdate';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { ControlMessage } from './protocolSchemas';
import type { DocTextMutation } from './docTextMutation';
import { cachedFacetParamResolver } from './facetParamResolver';
import type { Moment } from './changes/moments';
import { PlayingBuffers } from './playingBuffers';
import type { SharedBuffer } from './sharedBuffers';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostSlotClaimsDeps {
    docs: WorkspaceDocStore;
    playback: HostPlaybackController;
    broadcastControl: (msg: ControlMessage) => void;
    emitState: () => void;
    isDisposed: () => boolean;
    getSchemas: () => readonly ModuleSchema[] | undefined;
    /** The host's own peer id, whose an edit is that no performer made. */
    hostId: () => string;
}

/**
 * The host's slot claims, control locks and the shared buffers that tell whose
 * each edit is, plus the broadcasts that keep peers in step.
 */
export class HostSlotClaims {
    private readonly claims = new HostClaimStore();
    private readonly controlLocks = new HostControlLockStore();
    private controlLockPruneTimer: ReturnType<typeof setInterval> | null = null;
    private readonly paramResolver: () => FacetParamResolver | undefined;
    private buffers: PlayingBuffers;
    /**
     * The buffers as they would be had no queued update landed in them, which
     * follow every edit until those play, and each moment as it is in them.
     */
    private kept: ReturnType<PlayingBuffers['fork']> | null = null;

    constructor(private readonly deps: HostSlotClaimsDeps) {
        this.paramResolver = cachedFacetParamResolver(deps.getSchemas);
        this.buffers = new PlayingBuffers(
            deps.playback.state,
            deps.hostId,
            this.paramResolver,
        );
    }

    /** `kept`, while an update waits for its bar. */
    private get waiting(): typeof this.kept {
        if (this.kept?.buffers.state !== this.deps.playback.before) {
            this.kept = null;
        }
        return this.kept;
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

    /** Attributes a text edit in a buffer that plays or is about to. */
    handleTextMutation(mutation: DocTextMutation): void {
        this.waiting?.buffers.edit(mutation);
        const buffer = this.buffers.edit(mutation);
        if (buffer && this.updateClaims(buffer)) {
            this.broadcastClaims();
        }
    }

    /** Attributes what a buffer saved over the one at `path` changes in it. */
    handleOverwrite(path: string, author: string): void {
        if (this.syncPlaying(path, author)) {
            this.broadcastClaims();
        }
    }

    /**
     * Re-syncs claims after what plays of a buffer changes, or after `author`
     * replaces its text.
     */
    syncPlaying(normalized: string, author?: string): boolean {
        const text = this.deps.docs.getContent(normalized);
        if (text === null) {
            return this.claims.deletePath(normalized);
        }
        this.waiting?.buffers.at(normalized, text, author);
        const buffer = this.buffers.at(normalized, text, author);
        return buffer
            ? this.updateClaims(buffer)
            : this.claims.deletePath(normalized);
    }

    /**
     * Remembers a buffer that reads `text`, for an update of it asked for now,
     * until `forgetMoment` or the update lands.
     */
    momentOf(normalized: string, text: string): Moment {
        const moment = this.buffers.mark(normalized, text);
        const { waiting } = this;
        waiting?.moments.set(moment, waiting.buffers.mark(normalized, text));
        return moment;
    }

    forgetMoment(moment: Moment): void {
        this.buffers.forget(moment);
        const { waiting } = this;
        const kept = waiting?.moments.get(moment);
        if (waiting && kept) {
            waiting.buffers.forget(kept);
            waiting.moments.delete(moment);
        }
    }

    private updateClaims({ owners, path }: SharedBuffer): boolean {
        return (
            this.deps.playback.isPlayingBuffer(path) &&
            this.claims.set(path, owners)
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
     * Settles claims after a run commits: those of other buffers end, and the
     * edits it plays, as they were when it was asked for, stop being pending.
     */
    settleCommittedRun({
        accepted,
        moment,
        run,
        senderId,
    }: Pick<AskedRun, 'accepted' | 'moment' | 'run' | 'senderId'>): void {
        const { before } = this.deps.playback;
        if (before && !this.waiting) {
            this.kept = this.buffers.fork(before);
        }
        this.buffers.land(senderId, accepted.length > 0, moment);
        this.syncOnly(run.bufferPath);
    }

    /**
     * Settles claims after the queued updates are taken back: what they would
     * have played is pending again. Returns each moment as it is without them,
     * of which only those of `awaited` stay remembered.
     */
    settleCancelledRuns(
        awaited: ReadonlySet<Moment>,
    ): ReadonlyMap<Moment, Moment> {
        const { state } = this.deps.playback;
        if (this.kept?.buffers.state !== state) {
            throw new Error('No queued update was taken back');
        }
        const { buffers, moments } = this.kept;
        this.buffers = buffers;
        this.kept = null;
        for (const [moment, kept] of moments) {
            if (!awaited.has(moment)) {
                buffers.forget(kept);
            }
        }
        this.syncOnly(state.bufferPath);
        return moments;
    }

    /** Tells peers the claims of the buffer at `path`, and ends all others. */
    private syncOnly(path: string | null): void {
        const cleared = this.claims.clearExcept(path);
        const settled = path !== null && this.syncPlaying(path);
        if (cleared || settled) {
            this.broadcastClaims();
        }
    }

    /** Forgets every edit and claim when playback stops. */
    clearForStop(): void {
        this.buffers.clear();
        this.kept = null;
        if (this.claims.clearExcept(null)) {
            this.broadcastClaims();
        }
    }

    deleteFacets(normalized: string): void {
        this.buffers.deletePath(normalized);
        this.kept?.buffers.deletePath(normalized);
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
        this.buffers.remapPath(oldNorm, newNorm);
        this.kept?.buffers.remapPath(oldNorm, newNorm);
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
        this.buffers.clear();
        this.kept = null;
    }
}
