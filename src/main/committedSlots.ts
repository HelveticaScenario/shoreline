import type { SemanticControlIntent } from '../shared/sessionTypes';
import {
    assembleCommittedSource,
    SlotRegistry,
    type CommittedSlot,
} from './dsl/slotRegistry';
import type { SlotSubprogramResult } from './dsl/slotExecutor';
import {
    commitControlToRegistry,
    patchRunSource,
    type LiveControlCommitOptions,
} from './session/hostCommittedControl';

/** What a run submitted, from which its result for the renderer is made. */
export interface SubmittedRun {
    moduleIdRemap: Record<string, string>;
    sub: Extract<SlotSubprogramResult, { status: 'ok' }>;
}

interface Submission {
    key: string;
    run: SubmittedRun;
    snapshots: ReadonlyMap<string, CommittedSlot>;
    /** The source the update plays. */
    source: string;
    sourceId: string | null;
    updateId: number;
}

/** The patch an applied update plays, and the buffer it was run from. */
export interface PlayedSubmission {
    sourceId: string | null;
    /** The run's source, or its committed slots assembled when some were held. */
    source: string;
    snapshots: ReadonlyMap<string, CommittedSlot>;
    updateId: number;
}

/** An update the engine plays or holds for its bar. */
export interface StandingSubmission {
    run: SubmittedRun;
    snapshots: ReadonlyMap<string, CommittedSlot>;
    source: string;
    sourceId: string | null;
    updateId: number;
    /** Whether the engine has yet to apply it. */
    waiting: boolean;
}

/** Submissions older than this can no longer be the latest one standing. */
const MAX_SUBMISSIONS = 16;

const slotSourceKey = (sourceId: string | undefined): string =>
    sourceId ?? '__default__';

const inSourceOrder = (
    snapshots: ReadonlyMap<string, CommittedSlot>,
): CommittedSlot[] => [...snapshots.values()].sort((a, b) => a.order - b.order);

/**
 * The slot snapshots of each update submitted to the engine, which the next
 * run of the same buffer holds broken slots at. A queued update the engine
 * reports as cancelled never plays, so its snapshots drop out and the run
 * holds the ones before it. Control edits the engine applies live commit
 * into them, so they always hold what the engine plays.
 */
export class CommittedSlots {
    private submissions: Submission[] = [];

    /**
     * A registry holding the snapshots of the latest update standing when it
     * is of `sourceId`'s buffer, or an empty one, so a refused run of another
     * buffer leaves the playing buffer's snapshots in place.
     */
    registryFor(
        sourceId: string | undefined,
        lastCancelledUpdateId: number,
    ): SlotRegistry {
        this.submissions = this.submissions.filter(
            (s) => s.updateId !== lastCancelledUpdateId,
        );
        const registry = new SlotRegistry();
        const latest = this.submissions.at(-1);
        if (latest?.key === slotSourceKey(sourceId)) {
            registry.commit(latest.snapshots);
        }
        return registry;
    }

    private playedIndex(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): number {
        return this.submissions.findLastIndex(
            (s) =>
                s.updateId <= lastAppliedUpdateId &&
                s.updateId !== lastCancelledUpdateId,
        );
    }

    /**
     * The latest submission the engine has applied, given the last update
     * ids it reports applied and cancelled, or null when none has.
     */
    played(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): PlayedSubmission | null {
        const applied =
            this.submissions[
                this.playedIndex(lastAppliedUpdateId, lastCancelledUpdateId)
            ];
        if (!applied) {
            return null;
        }
        const { snapshots, source, sourceId, updateId } = applied;
        return { snapshots, source, sourceId, updateId };
    }

    /**
     * The submission the engine plays and then the one it holds, given the
     * last update ids it reports applied and cancelled.
     */
    standing(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): StandingSubmission[] {
        const playing =
            this.submissions[
                this.playedIndex(lastAppliedUpdateId, lastCancelledUpdateId)
            ];
        // A submission discards the queued one before it, so only the latest
        // can still wait.
        const latest = this.submissions.at(-1);
        return [...new Set([playing, latest])].flatMap((submission) => {
            if (!submission || submission.updateId === lastCancelledUpdateId) {
                return [];
            }
            const { run, snapshots, source, sourceId, updateId } = submission;
            const waiting = updateId > lastAppliedUpdateId;
            return [{ run, snapshots, source, sourceId, updateId, waiting }];
        });
    }

    /**
     * Commits a control edit the engine applied live into the playing
     * submission and the queued ones of its buffer, which the engine plays
     * with the edit too once they apply.
     */
    applyLiveControl(
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): void {
        const from = this.playedIndex(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        if (from === -1) {
            return;
        }
        const { key } = this.submissions[from];
        for (let i = from; i < this.submissions.length; i++) {
            const submission = this.submissions[i];
            if (submission.key !== key) {
                continue;
            }
            const registry = new SlotRegistry();
            registry.commit(submission.snapshots);
            const committed = commitControlToRegistry(
                registry,
                intent,
                options,
            );
            if (!committed) {
                continue;
            }
            this.submissions[i] = {
                ...submission,
                snapshots: registry.snapshots,
                source:
                    patchRunSource(
                        submission.source,
                        committed,
                        intent,
                        options,
                    ) ??
                    assembleCommittedSource(inSourceOrder(registry.snapshots)),
            };
        }
    }

    /**
     * Notes that the engine took `run`, of `source` in `sourceId`'s buffer,
     * as update `updateId`.
     */
    record(
        sourceId: string | undefined,
        source: string,
        run: SubmittedRun,
        updateId: number,
    ): void {
        const { plan } = run.sub;
        this.submissions.push({
            key: slotSourceKey(sourceId),
            run,
            snapshots: plan.nextCommitted,
            source: plan.isComplete
                ? source
                : assembleCommittedSource(plan.orderedCommitted),
            sourceId: sourceId ?? null,
            updateId,
        });
        if (this.submissions.length > MAX_SUBMISSIONS) {
            this.submissions.shift();
        }
    }

    /** The engine holds no patch any more. */
    clear(): void {
        this.submissions = [];
    }
}
