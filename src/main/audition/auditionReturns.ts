import type { AuditionMark } from '../../shared/auditionTypes';
import type { DslExecuteRequest } from '../../shared/ipcTypes';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { withLiveControl } from '../committedSlots';
import type { LiveControlCommitOptions } from '../session/hostCommittedControl';
import type {
    PlayedSubmission,
    SubmittedRun,
    UpdateLedger,
} from '../updateLedger';

/** A run of the buffer: its slots, as its next run plans against them, and its text. */
export type BufferRun = Pick<SubmittedRun, 'snapshots' | 'source' | 'sourceId'>;

/** A buffer run that may become the return point, by the update that plays it. */
interface Candidate {
    updateId: number;
    run: BufferRun;
}

/** What the buffer returns to once the auditions it holds for end. */
export interface HeldReturn {
    /** The newest audition submitted while it is held. */
    since: number;
    /** What the buffer last ran, or null when nothing played before the auditions. */
    point: BufferRun | null;
}

/**
 * The buffer's return point while history nodes are auditioned. The first
 * audition submitted while none is held captures what plays and the newest
 * buffer run waiting to; each buffer run submitted while one is held joins
 * them. The point is the newest of those the engine has not cancelled, so a
 * cancelled run leaves it as it was. It is released when the engine stops,
 * when every audition it holds for was cancelled, or when a buffer run
 * submitted after every audition lands, which ends them.
 */
export class AuditionReturns {
    private held: { since: number; candidates: Candidate[] } | null = null;
    /** The auditions that may still sound, by update id. */
    private readonly auditions = new Map<number, AuditionMark>();
    /** The newest buffer run submitted since the engine last stopped. */
    private lastRun: Candidate | null = null;

    constructor(private readonly ledger: UpdateLedger) {
        ledger.watchPlayed((played) => {
            if (played) {
                this.follow(played);
            } else {
                this.reset();
            }
        });
    }

    private reset(): void {
        this.held = null;
        this.lastRun = null;
        this.auditions.clear();
    }

    /**
     * Notes run `updateId` of `request`, which the engine just took and which
     * is not yet recorded in the ledger, as `run`.
     */
    noteSubmitted(
        updateId: number,
        { audition }: Pick<DslExecuteRequest, 'audition'>,
        { snapshots, source, sourceId }: BufferRun,
    ): void {
        const held = this.returnPoint() && this.held;
        if (!audition) {
            this.lastRun = { run: { snapshots, source, sourceId }, updateId };
            held?.candidates.push(this.lastRun);
            return;
        }
        this.held = held
            ? { ...held, since: updateId }
            : { candidates: this.capture(), since: updateId };
        this.auditions.set(updateId, audition);
    }

    /** The return point held, or null when no audition holds one. */
    returnPoint(): HeldReturn | null {
        const played = this.ledger.played();
        if (played) {
            this.follow(played);
        } else if (!this.ledger.hasPending()) {
            // The engine stopped, or cancelled every run since it did.
            this.reset();
        }
        if (!this.held) {
            return null;
        }
        const candidates = this.held.candidates.filter(
            ({ updateId }) => !this.ledger.isCancelled(updateId),
        );
        this.held.candidates = candidates;
        return {
            point: candidates.at(-1)?.run ?? null,
            since: this.held.since,
        };
    }

    /** Whether run `updateId` auditions a history node. */
    isAudition(updateId: number): boolean {
        return this.auditions.has(updateId);
    }

    /** The audition the engine plays, or null while it plays a buffer. */
    playingAudition(): AuditionMark | null {
        const played = this.ledger.played();
        return (played && this.auditions.get(played.updateId)) ?? null;
    }

    /**
     * Commits a live control edit into the return point, so ending the
     * audition plays the buffer with it.
     */
    reviseControl(
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): void {
        if (!this.returnPoint() || !this.held) {
            return;
        }
        this.held.candidates = this.held.candidates.map((candidate) => {
            const revised = withLiveControl(candidate.run, intent, options);
            return revised
                ? { ...candidate, run: { ...candidate.run, ...revised } }
                : candidate;
        });
    }

    /**
     * What the buffer plays, and its newest run waiting to play, which the
     * first audition holds the point at. None when nothing plays or waits to.
     */
    private capture(): Candidate[] {
        const played = this.ledger.played();
        const candidates: Candidate[] = [];
        if (played) {
            const { snapshots, source, sourceId, updateId } = played;
            candidates.push({ run: { snapshots, source, sourceId }, updateId });
        }
        if (this.lastRun && this.lastRun.updateId > (played?.updateId ?? 0)) {
            candidates.push(this.lastRun);
        }
        return candidates;
    }

    /**
     * Ends the auditions that `played`, which the engine plays, replaced or
     * the engine cancelled, and the point once none is left or a buffer run
     * after every audition plays.
     */
    private follow(played: PlayedSubmission): void {
        for (const id of this.auditions.keys()) {
            if (
                id < played.updateId ||
                (id > played.updateId && this.ledger.isCancelled(id))
            ) {
                this.auditions.delete(id);
            }
        }
        if (
            this.held &&
            (this.auditions.size === 0 ||
                (!this.auditions.has(played.updateId) &&
                    played.updateId > this.held.since))
        ) {
            this.held = null;
        }
    }
}
