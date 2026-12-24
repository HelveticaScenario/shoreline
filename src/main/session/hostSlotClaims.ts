import type { ModuleSchema } from '@modular/core';
import type { FacetParamResolver } from '@shoreline/lang';
import { controlLockIdForCommitIntent } from '../../shared/controlLockIds';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { Update } from '../../structure/sharedPatch';
import { HostClaimStore } from './hostClaims';
import { HostControlLockStore } from './hostControlLocks';
import type { HostPlaybackController } from './hostPlayback';
import { parseTree } from './hostSlotTree';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { ControlMessage } from './protocolSchemas';
import type { DocTextMutation } from './docTextMutation';
import { cachedFacetParamResolver } from './facetParamResolver';
import { type BufferMoment, SharedBuffer } from './sharedBuffers';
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

/** How long broken text is left to its editors before the host mends it. */
const MEND_AFTER_MS = 1000;

/** Every slot of `text`, as it plays once all of it runs. */
const slotsOf = (text: string) =>
    new Map(
        parseTree(text)
            .slots.filter(({ kind }) => kind !== 'type')
            .map(({ id, sourceText }) => [id, sourceText]),
    );

/**
 * The host's slot claims, control locks and the shared buffer that tells whose
 * each edit is, plus the broadcasts that keep peers in step.
 */
export class HostSlotClaims {
    private readonly claims = new HostClaimStore();
    private readonly controlLocks = new HostControlLockStore();
    private controlLockPruneTimer: ReturnType<typeof setInterval> | null = null;
    private readonly paramResolver: () => FacetParamResolver | undefined;
    /** The playing buffer. */
    private shared: SharedBuffer | null = null;
    /** The buffer of a run that would replace the playing one. */
    private starting: SharedBuffer | null = null;
    private mendTimer: ReturnType<typeof setTimeout> | null = null;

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

    /** Attributes a text edit in the playing buffer to its author. */
    handleTextMutation(mutation: DocTextMutation): void {
        const { afterText, beforeText, filePath } = mutation;
        const author = mutation.author ?? this.deps.hostId();
        if (this.starting?.path === filePath) {
            this.starting.edit(afterText, author);
        }
        const shared = this.sharedAt(filePath, beforeText);
        if (!shared) {
            return;
        }
        shared.edit(afterText, author);
        this.mendLater();
        if (this.updateClaims(shared)) {
            this.broadcastClaims();
        }
    }

    /** Re-syncs claims after the committed sources of a buffer change. */
    syncCommitted(normalized: string): boolean {
        const text = this.deps.docs.getContent(normalized);
        const shared = text === null ? null : this.sharedAt(normalized, text);
        return shared
            ? this.updateClaims(shared)
            : this.claims.deletePath(normalized);
    }

    /** What an update of `text` asked for now is made of, if it plays. */
    momentOf(normalized: string, text: string): BufferMoment | null {
        return this.sharedAt(normalized, text)?.now ?? null;
    }

    /**
     * What an update of the playing buffer that `senderId` asked for at
     * `moment` plays.
     */
    composeUpdate(
        normalized: string,
        moment: BufferMoment,
        senderId: string,
        withNeeds: boolean,
    ): Update | null {
        this.starting = null;
        const text =
            this.deps.docs.getContent(normalized) ?? moment.written.source;
        const shared = this.sharedAt(normalized, text);
        return shared?.compose(senderId, withNeeds, moment) ?? null;
    }

    /** Notes edits to a buffer while a run that would make it play prepares. */
    startBuffer(normalized: string, text: string, senderId: string): void {
        this.starting = new SharedBuffer(
            normalized,
            { committed: slotsOf(text), source: text },
            text,
            senderId,
            this.paramResolver,
        );
        const now = this.deps.docs.getContent(normalized);
        if (now !== null && now !== text) {
            this.starting.edit(now, senderId);
        }
    }

    /** The playing buffer, brought to `text` and to what plays of it. */
    private sharedAt(path: string, text: string): SharedBuffer | null {
        const playing = this.deps.playback.getPlayingBuffer(path);
        if (!playing) {
            return null;
        }
        if (this.shared?.path !== path) {
            const hostId = this.deps.hostId();
            this.shared = new SharedBuffer(
                path,
                playing,
                text,
                hostId,
                this.paramResolver,
            );
        } else {
            this.shared.playingIs(playing);
            if (this.shared.text !== text) {
                this.shared.edit(text, this.deps.hostId());
            }
        }
        return this.shared;
    }

    private updateClaims(shared: SharedBuffer): boolean {
        const playing = this.deps.playback.getPlayingBuffer(shared.path);
        return (
            playing !== null &&
            this.claims.set(shared.path, shared.ownersNow(playing))
        );
    }

    /** Completes text that edits meeting in it left broken, once they stop. */
    private mendLater(): void {
        this.cancelMend();
        this.mendTimer = setTimeout(() => {
            this.mendTimer = null;
            const found = this.shared?.completion;
            if (found && this.shared && !this.deps.isDisposed()) {
                const { from, text, to } = found.edit;
                this.deps.docs.applyHostAtomicEdits(
                    this.shared.path,
                    [{ end: to, start: from, text }],
                    found.author,
                );
            }
        }, MEND_AFTER_MS);
    }

    private cancelMend(): void {
        if (this.mendTimer) {
            clearTimeout(this.mendTimer);
            this.mendTimer = null;
        }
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
     * edits of `update` that play as it composed them stop being pending.
     */
    settleCommittedRun(normalized: string, update: Update | null): void {
        const cleared = this.claims.clearExcept(normalized);
        const playing = this.deps.playback.getPlayingBuffer(normalized);
        if (update && playing && this.shared?.path === normalized) {
            this.shared.commit(update, playing);
        } else {
            this.shared =
                this.starting?.path === normalized ? this.starting : null;
        }
        this.starting = null;
        const settled = this.syncCommitted(normalized);
        if (cleared || settled) {
            this.broadcastClaims();
        }
    }

    /** Forgets every edit and claim when playback stops. */
    clearForStop(): void {
        this.forgetBuffers();
        if (this.claims.clearExcept(null)) {
            this.broadcastClaims();
        }
    }

    private forgetBuffers(): void {
        this.cancelMend();
        this.shared = null;
        this.starting = null;
    }

    deleteFacets(normalized: string): void {
        if (this.shared?.isUnder(normalized)) {
            this.shared = null;
        }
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
        this.shared?.remap(oldNorm, newNorm);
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
        this.forgetBuffers();
    }
}
