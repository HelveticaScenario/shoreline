import type { QueuedTrigger } from '@modular/core';
import type { FacetParamResolver } from '@shoreline/lang';
import type { SessionCancelRunResult } from '../../shared/sessionTypes';
import { assembleCommittedSource, SlotRegistry } from '../dsl/slotRegistry';
import { topoOrderCommitted } from '../dsl/slots/slotOrder';
import type { ControlEdit } from './hostCommittedControl';
import {
    commitControlTo,
    playsTheSame,
    remapPlaying,
    remapRuns,
    replayRuns,
    runsWithControl,
    withoutPath,
    type PlayingState,
    type QueuedRun,
    type QueuedUpdate,
} from './hostQueuedRuns';
import { PLAY_START_LEAD_MS } from './hostRunClock';
import type { PreparedRun } from './hostRunScope';
import { parseTree } from './hostSlotTree';
import { matchesOrUnder } from './sessionPathMaps';

/** What taking one performer's runs out of the queue came to. */
export interface CancelledRuns {
    outcome: SessionCancelRunResult;
    /** What plays again, when the engines must drop the queued update. */
    restored: PlayingState | null;
    /** Whether the baseline or the owed runs changed. */
    changed: boolean;
    /** Everyone else with a change that needed the cancelled ones to play. */
    stranded: ReadonlySet<string>;
}

const NOBODY: ReadonlySet<string> = new Set();

/** The runs waiting for their bar, and those a cancelled update held for others. */
export class HostRunQueue {
    /** The update waiting for its bar, until it lands or is cancelled. */
    private queued: QueuedUpdate | null = null;
    /**
     * Runs whose queued update was cancelled with someone else's in it. They
     * wait here to be queued again, before any other run commits.
     */
    private owed: readonly QueuedRun[] = [];

    /** `landingMs` tells when the last committed run lands, or landed. */
    constructor(
        private readonly landingMs: () => number,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    /** The update still waiting at `now`. */
    waiting(now: number): QueuedUpdate | null {
        if (this.queued && this.landingMs() <= now) {
            this.queued = null;
        }
        return this.queued;
    }

    forget(): void {
        this.queued = null;
        this.forgetOwed();
    }

    /** The buffer and performers of the runs waiting to be queued again. */
    getOwed(): {
        bufferPath: string;
        senderIds: string[];
        trigger: QueuedTrigger;
    } | null {
        const last = this.owed.at(-1);
        return last
            ? {
                  bufferPath: last.bufferPath,
                  senderIds: [...new Set(this.owed.map((r) => r.senderId))],
                  trigger: last.trigger,
              }
            : null;
    }

    forgetOwed(): void {
        this.owed = [];
    }

    private replay(playing: PlayingState, runs: readonly QueuedRun[]) {
        return replayRuns(playing, runs, this.paramResolver());
    }

    /**
     * Takes `senderId`'s runs out of the update waiting for its bar, after
     * which `committed` plays. Everyone else's runs in it are owed. An update
     * that plays the same without them stays queued.
     */
    cancel(
        senderId: string,
        committed: PlayingState,
        now: number,
    ): CancelledRuns {
        const unchanged = {
            changed: false,
            restored: null,
            stranded: NOBODY,
        } as const;
        const others = (runs: readonly QueuedRun[]) =>
            runs.filter((r) => r.senderId !== senderId);
        const owed = others(this.owed);
        if (owed.length < this.owed.length) {
            const { runs, stranded } = this.replay(committed, owed);
            this.owed = runs;
            return {
                changed: true,
                outcome: 'cancelled',
                restored: null,
                stranded,
            };
        }
        const queued = this.waiting(now);
        if (!queued?.runs.some((r) => r.senderId === senderId)) {
            return { ...unchanged, outcome: 'none' };
        }
        const kept = this.replay(queued.playing, others(queued.runs));
        const all = this.replay(queued.playing, queued.runs);
        if (
            kept.runs.length > 0 &&
            kept.bufferPath === committed.bufferPath &&
            playsTheSame(kept.slots, all.slots)
        ) {
            queued.runs = kept.runs;
            return { ...unchanged, outcome: 'cancelled' };
        }
        if (this.landingMs() - now < PLAY_START_LEAD_MS) {
            return { ...unchanged, outcome: 'late' };
        }
        this.queued = null;
        this.owed = kept.runs;
        return {
            changed: true,
            outcome: 'cancelled',
            restored: queued.playing,
            stranded: kept.stranded,
        };
    }

    /** The run that queues the owed ones again: `committed` with them in it. */
    prepareOwed(committed: PlayingState): PreparedRun {
        const { slots } = this.replay(committed, this.owed);
        const registry = new SlotRegistry();
        registry.commit(slots);
        const runSource = assembleCommittedSource(topoOrderCommitted(slots));
        return {
            effectiveTargetSet: new Set(),
            registry,
            runSource,
            tree: parseTree(runSource),
        };
    }

    /**
     * Every run a commit holds: those still waiting for their bar, and `run`.
     * Null stands for the owed ones, which are owed no longer.
     */
    takeRuns(run: QueuedRun | null): readonly QueuedRun[] {
        const added = run ? [run] : this.owed;
        if (!run) {
            this.forgetOwed();
        }
        return [...(this.queued?.runs ?? []), ...added];
    }

    setQueued(queued: QueuedUpdate | null): void {
        this.queued = queued;
    }

    /** The buffer still heard while a switch to another waits for its bar. */
    getSoundingPath(now: number): string | null {
        return this.waiting(now)?.playing.bufferPath ?? null;
    }

    /** What plays of buffer `path` until the update lands. */
    getSoundingRegistry(path: string, now: number): SlotRegistry | null {
        const playing = this.waiting(now)?.playing;
        return playing?.bufferPath === path ? playing.registry : null;
    }

    /**
     * Commits a control edit into what plays until the update lands, and into
     * the runs a cancel would queue again: the engines play the control
     * already, so it stays whoever cancels.
     */
    applyControl(edit: ControlEdit): void {
        this.owed = runsWithControl(this.owed, edit);
        if (this.queued) {
            this.queued.runs = runsWithControl(this.queued.runs, edit);
            commitControlTo(this.queued.playing, edit);
        }
    }

    remapPath(oldPath: string, newPath: string): void {
        this.owed = remapRuns(this.owed, oldPath, newPath);
        if (this.queued) {
            this.queued = {
                playing: remapPlaying(this.queued.playing, oldPath, newPath),
                runs: remapRuns(this.queued.runs, oldPath, newPath),
            };
        }
    }

    /**
     * Drops the runs of a removed buffer. When it is the one still heard, a
     * cancel leaves nothing playing.
     */
    deletePath(path: string): void {
        const without = (runs: readonly QueuedRun[]) =>
            runs.filter((r) => !matchesOrUnder(r.bufferPath, path));
        this.owed = without(this.owed);
        if (this.queued) {
            this.queued = {
                playing: withoutPath(this.queued.playing, path),
                runs: without(this.queued.runs),
            };
        }
    }
}
