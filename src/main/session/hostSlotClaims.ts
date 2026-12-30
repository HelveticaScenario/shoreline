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
import type { TextEdit } from './changes/changes';
import type { Moment } from './changes/moments';
import { SharedBuffer } from './sharedBuffers';
import { playingSourceIn } from './standing';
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

/** What a change to a buffer did, each edit to the text the last one left. */
function editsOf(delta: DocTextMutation['delta']): TextEdit[] {
    const edits: TextEdit[] = [];
    let at = 0;
    for (const { delete: deleted = 0, insert, retain = 0 } of delta) {
        at += retain;
        const text = typeof insert === 'string' ? insert : '';
        const last = edits.at(-1);
        if (last && last.start + last.text.length === at && retain === 0) {
            edits[edits.length - 1] = {
                end: last.end + deleted,
                start: last.start,
                text: last.text + text,
            };
        } else if (text !== '' || deleted > 0) {
            edits.push({ end: at + deleted, start: at, text });
        }
        at += text.length;
    }
    return edits;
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
    /** The buffer that plays, and those that an update waits for. */
    private buffers: SharedBuffer[] = [];
    /** Which waiting run the buffers are kept for, to be put back as they were. */
    private hold: number | null = null;

    constructor(private readonly deps: HostSlotClaimsDeps) {
        this.paramResolver = cachedFacetParamResolver(deps.getSchemas);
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
        const { beforeText, filePath, kind } = mutation;
        if (this.hold !== null && !this.deps.playback.cancellable) {
            this.keepFor(null);
            this.dropIdle();
        }
        const author = mutation.author ?? this.deps.hostId();
        const buffer = this.bufferAt(filePath, beforeText);
        if (!buffer) {
            return;
        }
        buffer.edit(editsOf(mutation.delta), author, kind);
        this.deps.playback.layOut(filePath, buffer.playing);
        if (this.updateClaims(buffer)) {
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
        const buffer =
            text === null ? null : this.bufferAt(normalized, text, author);
        return buffer
            ? this.updateClaims(buffer)
            : this.claims.deletePath(normalized);
    }

    /**
     * Remembers a buffer that reads `text`, for an update of it asked for now,
     * until `forgetMoment`.
     */
    momentOf(normalized: string, text: string): Moment {
        const buffer =
            this.bufferAt(normalized, text) ?? this.track(normalized, text);
        return buffer.mark();
    }

    forgetMoment(moment: Moment): void {
        this.buffers.forEach((buffer) => buffer.forget(moment));
        this.dropIdle();
    }

    /**
     * The buffer at `path` brought to `text`, which `author` made of it, if it
     * plays or is awaited.
     */
    private bufferAt(
        path: string,
        text: string,
        author = this.deps.hostId(),
    ): SharedBuffer | null {
        const { playback } = this.deps;
        const playing = playback.playingSource(path);
        const known = this.buffers.find((each) => each.path === path);
        if (known) {
            known.playingIs(playing);
            known.become(text, author, 'typing');
            return known;
        }
        if (playing === null) {
            return null;
        }
        // It can differ only in its layout from what played before the session.
        const buffer = this.track(path, playing);
        buffer.become(text, author, 'format');
        playback.layOut(path, buffer.playing);
        return buffer;
    }

    private track(path: string, playing: string): SharedBuffer {
        const buffer = new SharedBuffer(path, playing, this.paramResolver);
        this.buffers.push(buffer);
        return buffer;
    }

    /** Forgets the buffers that neither play nor are awaited. */
    private dropIdle(): void {
        this.buffers = this.buffers.filter(
            ({ isAwaited, isKept, path }) =>
                isAwaited || isKept || this.deps.playback.isPlayingBuffer(path),
        );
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
        normalized,
        senderId,
    }: Omit<AskedRun, 'run' | 'source' | 'trigger'>): void {
        this.keepBefore();
        const cleared = this.claims.clearExcept(normalized);
        for (const buffer of this.buffers) {
            const playing = this.deps.playback.playingSource(buffer.path);
            if (playing === null) {
                buffer.playingIs(null);
            } else {
                buffer.commit(senderId, accepted.length > 0, moment, playing);
                this.deps.playback.layOut(buffer.path, buffer.playing);
            }
        }
        this.dropIdle();
        const settled = this.syncPlaying(normalized);
        if (cleared || settled) {
            this.broadcastClaims();
        }
    }

    /** Keeps every buffer as it is before a run that can still be cancelled. */
    private keepBefore(): void {
        const { docs, playback } = this.deps;
        const { cancellable } = playback;
        const hold = cancellable?.hold ?? null;
        // Runs that land together are cancelled together.
        if (hold === this.hold) {
            return;
        }
        this.keepFor(null);
        if (!cancellable) {
            return;
        }
        const path = cancellable.before.activeBufferPath;
        const playing = path && playingSourceIn(cancellable.before, path);
        const text = path && docs.getContent(path);
        if (
            path !== null &&
            playing !== null &&
            text !== null &&
            !this.buffers.some((buffer) => buffer.path === path)
        ) {
            this.track(path, playing).become(
                text,
                this.deps.hostId(),
                'format',
            );
        }
        this.keepFor(hold);
    }

    private keepFor(hold: number | null): void {
        this.hold = hold;
        this.buffers.forEach((buffer) =>
            hold === null ? buffer.letGo() : buffer.keep(),
        );
    }

    /** Makes the edits of a cancelled run pending again. */
    restoreCancelledRun(): void {
        const { playback } = this.deps;
        for (const buffer of this.buffers) {
            const playing = playback.playingSource(buffer.path);
            if (buffer.isKept) {
                buffer.putBack(playing);
                playback.layOut(buffer.path, buffer.playing);
            } else {
                buffer.playingIs(playing);
            }
        }
        this.hold = null;
        this.dropIdle();
        const path = playback.getActiveBufferPath();
        const cleared = this.claims.clearExcept(path);
        const settled = path !== null && this.syncPlaying(path);
        if (cleared || settled) {
            this.broadcastClaims();
        }
    }

    /** Forgets every edit and claim when playback stops. */
    clearForStop(): void {
        this.buffers = [];
        this.hold = null;
        if (this.claims.clearExcept(null)) {
            this.broadcastClaims();
        }
    }

    deleteFacets(normalized: string): void {
        this.buffers = this.buffers.filter(
            (buffer) => !buffer.isUnder(normalized),
        );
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
        this.buffers.forEach((buffer) => buffer.remap(oldNorm, newNorm));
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
        this.buffers = [];
    }
}
