import type {
    PatchCommit,
    PatchGraph,
    Synthesizer,
    UpdateRoute,
    UpdateStatus,
} from '@modular/core';
import {
    assembleCommittedSource,
    assembleSnapshots,
    type CommittedSlot,
    type SlotMergePlan,
} from './dsl/slotRegistry';

type Snapshots = ReadonlyMap<string, CommittedSlot>;

/** How often runs still waiting on the engine are settled while someone listens. */
const PENDING_POLL_MS = 250;

/** A run the engine took, as its commit reported it. */
export interface SubmittedRun {
    updateId: number;
    commit: Pick<PatchCommit, 'route' | 'slots'>;
    /** The slot snapshots the run's source commits. */
    snapshots: Snapshots;
    graph: PatchGraph;
    /** The source the run plays. */
    source: string;
    sourceId: string | null;
}

interface Submission {
    updateId: number;
    route: UpdateRoute;
    /** The slots the engine sent for a slot run; every slot for a whole one. */
    sentSlots: 'all' | ReadonlySet<string>;
    /**
     * The slots whose snapshots differ from the latest submitted ones of its
     * buffer when the run was recorded, the only ones a slot run can change.
     */
    changed: ReadonlySet<string>;
    snapshots: Snapshots;
    graph: PatchGraph;
    source: string;
    sourceId: string | null;
    status: UpdateStatus;
    fired: ReadonlySet<string>;
}

/** What a run of the ledger adds up to: what plays, or what was sent. */
interface View {
    snapshots: Snapshots;
    source: string;
    sourceId: string | null;
    graph: PatchGraph;
    /** The newest run the view takes from. */
    updateId: number;
}

/** The patch the engine plays, and the buffer it was run from. */
export interface PlayedSubmission {
    sourceId: string | null;
    /** The run's source, or its committed slots assembled when some were held. */
    source: string;
    snapshots: ReadonlyMap<string, CommittedSlot>;
    /** The newest run it takes from. */
    updateId: number;
}

/**
 * Called with what plays each time it changes; null once nothing does.
 * `revised` is true when a control edit (`revise`) made the change, false
 * when a run landed or the engine stopped.
 */
export type PlayedListener = (
    played: PlayedSubmission | null,
    revised: boolean,
) => void;

/** The module ids, wiring and buffer of what the engine plays. */
export interface PlayingBaseline {
    patchGraph: PatchGraph | null;
    sourceId: string | null;
}

/** Revises a run's slot snapshots and source, or returns null to leave them. */
export type SubmissionRevision = (
    run: Pick<View, 'snapshots' | 'source' | 'updateId'>,
) => Pick<View, 'snapshots' | 'source'> | null;

type Contribution = 'all' | 'none' | ReadonlySet<string>;

const sameSnapshots = (a: Snapshots, b: Snapshots): boolean =>
    a.size === b.size &&
    [...a].every(([id, slot]) => b.get(id)?.sourceText === slot.sourceText);

/** The slots whose text differs between `from` and `to`, added and removed ones included. */
function changedSlots(from: Snapshots, to: Snapshots): ReadonlySet<string> {
    const ids = new Set([...from.keys(), ...to.keys()]);
    return new Set(
        [...ids].filter(
            (id) => from.get(id)?.sourceText !== to.get(id)?.sourceText,
        ),
    );
}

/** `changed` less the slots the engine sent that never fired. */
function withoutUnfired(run: Submission, changed: ReadonlySet<string>) {
    const unfired = (id: string) =>
        run.sentSlots !== 'all' && run.sentSlots.has(id) && !run.fired.has(id);
    return new Set([...changed].filter((id) => !unfired(id)));
}

/**
 * The slots of `run` a view takes. What was sent counts a run until it is
 * cancelled; what plays counts a whole run once applied and a slot run's
 * slots as they fire. A settled slot run leaves out the slots it sent that
 * never fired, and keeps the ones it changed without sending, whose modules
 * play the same either way.
 */
function contribution(run: Submission, playing: boolean): Contribution {
    if (run.status === 'cancelled') {
        return 'none';
    }
    if (run.route === 'whole') {
        return !playing || run.status === 'applied' ? 'all' : 'none';
    }
    if (run.status === 'applied') {
        return withoutUnfired(run, run.changed);
    }
    return playing
        ? new Set([...run.changed].filter((id) => run.fired.has(id)))
        : run.changed;
}

function overlay(
    view: View | null,
    run: Submission,
    taken: Contribution,
): View | null {
    if (taken === 'none' || (taken !== 'all' && taken.size === 0)) {
        return view;
    }
    const { graph, snapshots, source, sourceId, updateId } = run;
    if (taken === 'all' || view === null) {
        return { graph, snapshots, source, sourceId, updateId };
    }
    const next = new Map(view.snapshots);
    for (const id of taken) {
        const slot = snapshots.get(id);
        if (slot) {
            next.set(id, slot);
        } else {
            next.delete(id);
        }
    }
    return {
        graph,
        snapshots: next,
        source: sameSnapshots(next, snapshots)
            ? source
            : assembleSnapshots(next),
        sourceId,
        updateId,
    };
}

/**
 * Every run submitted to the engine that can still bear on what plays: the
 * runs folded into `base` once they and every run before them settled, and
 * the ones after it. A whole run replaces every slot; a slot run replaces
 * only the slots it changed, as the engine reports them firing. The engine
 * settles each run (`updateOutcomes`), which the ledger asks for whenever it
 * is read, and every 250 ms while a run waits and someone watches.
 */
export class UpdateLedger {
    private base: View | null = null;
    private runs: Submission[] = [];
    private readonly listeners = new Set<PlayedListener>();
    /** What plays as listeners last heard it. */
    private heard: Pick<View, 'source' | 'sourceId'> | null = null;
    private poll: ReturnType<typeof setInterval> | null = null;

    constructor(private readonly synth: Pick<Synthesizer, 'updateOutcomes'>) {}

    /** Notes that the engine took `run`. */
    record(run: SubmittedRun): void {
        const { commit, ...rest } = run;
        this.settle();
        const latest = this.view(false);
        this.runs.push({
            ...rest,
            changed: changedSlots(
                latest?.sourceId === run.sourceId
                    ? latest.snapshots
                    : new Map(),
                run.snapshots,
            ),
            fired: new Set(),
            route: commit.route,
            sentSlots: commit.route === 'whole' ? 'all' : new Set(commit.slots),
            status: 'pending',
        });
        if (this.listeners.size > 0) {
            this.poll ??= setInterval(() => this.settle(), PENDING_POLL_MS);
        }
    }

    /**
     * The slot snapshots planning a run of `sourceId`'s buffer starts from:
     * what plays, overlaid by every run still waiting to. Empty when the
     * latest run is of another buffer.
     */
    latestSubmitted(sourceId: string | null): Snapshots {
        return this.latestRun(sourceId)?.snapshots ?? new Map();
    }

    /** The slots and source `latestSubmitted` reads, or null when the latest run is of another buffer. */
    latestRun(
        sourceId: string | null,
    ): Pick<View, 'snapshots' | 'source'> | null {
        this.settle();
        const latest = this.view(false);
        return latest?.sourceId === sourceId ? latest : null;
    }

    /** What the engine plays, or null when it plays no run. */
    played(): PlayedSubmission | null {
        this.settle();
        return this.playedNow();
    }

    /**
     * Calls `listener` each time the source or buffer of what plays changes,
     * as settling, a control edit or `clear` finds it; a run landing is heard
     * within 250 ms with no other reader. Returns a function that stops the
     * calls.
     */
    watchPlayed(listener: PlayedListener): () => void {
        if (this.listeners.size === 0) {
            this.heard = this.playedNow();
        }
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Whether the engine cancelled run `updateId`, so it never plays. */
    isCancelled(updateId: number): boolean {
        return this.synth.updateOutcomes([updateId])[0]?.status === 'cancelled';
    }

    /** Whether a run waits on the engine to apply, fire or cancel it, as last settled. */
    hasPending(): boolean {
        return this.runs.some((run) => run.status === 'pending');
    }

    /**
     * The patch a new run is reconciled against and the buffer it came from.
     * A slot run keeps the module ids and wiring of the patch it swaps into.
     */
    baseline(): PlayingBaseline {
        this.settle();
        const played = this.view(true);
        return {
            patchGraph: played?.graph ?? null,
            sourceId: played?.sourceId ?? null,
        };
    }

    /**
     * Applies `revise` to what plays and every run waiting to play of the
     * playing buffer, as the engine applies a control edit to each of them.
     */
    revise(revise: SubmissionRevision): void {
        // Runs that landed are heard before the edit, as changes of their own.
        this.settle();
        const played = this.view(true);
        if (played === null) {
            return;
        }
        const apply = <T extends View>(run: T): T => {
            const revised =
                run.sourceId === played.sourceId ? revise(run) : null;
            return revised ? { ...run, ...revised } : run;
        };
        this.base = this.base && apply(this.base);
        this.runs = this.runs.map((run) =>
            run.status === 'cancelled' ? run : apply(run),
        );
        this.notifyPlayed(true);
    }

    /**
     * The engine holds no patch any more. Runs that landed before it stopped
     * are settled first, so listeners hear what played up to the stop.
     */
    clear(): void {
        this.settle();
        this.base = null;
        this.runs = [];
        this.stopPolling();
        this.notifyPlayed(false);
    }

    private playedNow(): PlayedSubmission | null {
        const played = this.view(true);
        return (
            played && {
                snapshots: played.snapshots,
                source: played.source,
                sourceId: played.sourceId,
                updateId: played.updateId,
            }
        );
    }

    private stopPolling(): void {
        if (this.poll) {
            clearInterval(this.poll);
            this.poll = null;
        }
    }

    private notifyPlayed(revised: boolean): void {
        if (this.listeners.size === 0) {
            return;
        }
        const played = this.playedNow();
        const heard = this.heard;
        if (
            played?.source === heard?.source &&
            played?.sourceId === heard?.sourceId
        ) {
            return;
        }
        this.heard = played && {
            source: played.source,
            sourceId: played.sourceId,
        };
        for (const listener of this.listeners) {
            listener(played, revised);
        }
    }

    private view(playing: boolean): View | null {
        return this.runs.reduce(
            (view, run) => overlay(view, run, contribution(run, playing)),
            this.base,
        );
    }

    private settle(): void {
        const pending = this.runs.filter((run) => run.status === 'pending');
        let settled = false;
        if (pending.length > 0) {
            const outcomes = new Map(
                this.synth
                    .updateOutcomes(pending.map((run) => run.updateId))
                    .map((outcome) => [outcome.updateId, outcome]),
            );
            this.runs = this.runs.map((run) => {
                const outcome = outcomes.get(run.updateId);
                if (
                    !outcome ||
                    (outcome.status === run.status &&
                        outcome.firedSlots.length === run.fired.size)
                ) {
                    return run;
                }
                settled = true;
                return {
                    ...run,
                    fired: new Set(outcome.firedSlots),
                    status: outcome.status,
                };
            });
        }
        while (this.runs.length > 0 && this.runs[0].status !== 'pending') {
            const run = this.runs.shift()!;
            this.base = overlay(this.base, run, contribution(run, true));
        }
        if (!this.hasPending()) {
            this.stopPolling();
        }
        if (settled) {
            this.notifyPlayed(false);
        }
    }
}

/**
 * The run of slot merge `plan` of `source`, from `sourceId`'s buffer, which
 * the engine took as update `updateId`: it plays `source` as written, or its
 * committed slots assembled when some were held.
 */
export function runOfPlan(
    plan: SlotMergePlan,
    source: string,
    sourceId: string | undefined,
    graph: PatchGraph,
    updateId: number,
    commit: SubmittedRun['commit'],
): SubmittedRun {
    return {
        commit,
        graph,
        snapshots: plan.nextCommitted,
        source: plan.isComplete
            ? source
            : assembleCommittedSource(plan.orderedCommitted),
        sourceId: sourceId ?? null,
        updateId,
    };
}
