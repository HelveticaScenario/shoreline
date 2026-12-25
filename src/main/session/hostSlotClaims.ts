import type { ModuleSchema } from '@modular/core';
import type { FacetParamResolver } from '@shoreline/lang';
import { controlLockIdForCommitIntent } from '../../shared/controlLockIds';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { HostClaimStore } from './hostClaims';
import { HostControlLockStore } from './hostControlLocks';
import type { HostPlaybackController } from './hostPlayback';
import { parseTree } from './hostSlotTree';
import type { AskedRun } from './hostUpdate';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { ControlMessage } from './protocolSchemas';
import type { DocTextMutation } from './docTextMutation';
import { cachedFacetParamResolver } from './facetParamResolver';
import type { TextEdit } from './changes/changes';
import type { Moment } from './changes/moments';
import type { Update } from './changes/needs';
import { SharedBuffer } from './sharedBuffers';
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
        const { beforeText, filePath, isControl } = mutation;
        const author = mutation.author ?? this.deps.hostId();
        const edits = editsOf(mutation.delta);
        if (this.starting?.path === filePath) {
            this.starting.edit(edits, author, isControl);
        }
        const shared = this.sharedAt(filePath, beforeText);
        if (!shared) {
            return;
        }
        shared.edit(edits, author, isControl);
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

    /**
     * Remembers a buffer that plays, or is about to, for an update of it asked
     * for now, until `forgetMoment`.
     */
    momentOf(normalized: string): Moment | null {
        const text = this.deps.docs.getContent(normalized);
        const shared = text === null ? null : this.sharedAt(normalized, text);
        if (!shared && this.starting?.path === normalized) {
            return this.starting.mark();
        }
        return shared?.mark() ?? null;
    }

    forgetMoment(moment: Moment | null): void {
        if (moment) {
            this.shared?.forget(moment);
            this.starting?.forget(moment);
        }
    }

    /**
     * What an update of the playing buffer that `senderId` asked for at
     * `moment` plays.
     */
    composeUpdate(
        normalized: string,
        moment: Moment,
        senderId: string,
        withNeeds: boolean,
    ): Update | null {
        this.starting = null;
        const text = this.deps.docs.getContent(normalized);
        const shared = text === null ? null : this.sharedAt(normalized, text);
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
            this.starting.become(now, senderId);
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
            this.shared.become(text, this.deps.hostId());
        }
        return this.shared;
    }

    private updateClaims(shared: SharedBuffer): boolean {
        const playing = this.deps.playback.getPlayingBuffer(shared.path);
        return playing !== null && this.claims.set(shared.path, shared.owners);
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
        moment,
        normalized,
        senderId,
        withNeeds,
    }: Pick<
        AskedRun,
        'moment' | 'normalized' | 'senderId' | 'withNeeds'
    >): void {
        const cleared = this.claims.clearExcept(normalized);
        const playing = this.deps.playback.getPlayingBuffer(normalized);
        if (moment && playing && this.shared?.path === normalized) {
            this.shared.commit(senderId, withNeeds, moment, playing);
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
