import type { QueuedTrigger } from '@modular/core';
import type { FacetParamResolver } from '@shoreline/lang';
import type {
    SemanticControlIntent,
    SessionCancelRunResult,
} from '../../shared/sessionTypes';
import { assembleCommittedSource, SlotRegistry } from '../dsl/slotRegistry';
import { topoOrderCommitted } from '../dsl/slots/slotOrder';
import {
    commitControlToRegistry,
    withControl,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import {
    involvesPath,
    playsTheSame,
    remapPlayback,
    remapRuns,
    replayRuns,
    type PlayingState,
    type QueuedRun,
    type QueuedUpdate,
} from './hostQueuedRuns';
import { PLAY_START_LEAD_MS } from './hostRunClock';
import type { PreparedRun } from './hostRunScope';
import { parseTree } from './hostSlotTree';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/** What taking one performer's runs out of the queue came to. */
export interface CancelledRuns {
    outcome: SessionCancelRunResult;
    /** What plays again, when the engines must drop the queued update. */
    restored: PlayingState | null;
    /** Whether the baseline or the owed runs changed. */
    changed: boolean;
}

/** The runs waiting for their bar, and those a cancelled update held for others. */
export class HostRunQueue {
    /** The update waiting for its bar, until it lands or is cancelled. */
    private queued: QueuedUpdate | null = null;
    /**
     * Runs whose queued update was cancelled with someone else's in it. They
     * wait here to be queued again, and any run committed first carries them.
     */
    private owed: readonly QueuedRun[] = [];
    /** The run that queues the owed ones again, and the runs it carries. */
    private requeue: {
        prepared: PreparedRun;
        runs: readonly QueuedRun[];
    } | null = null;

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
        this.requeue = null;
    }

    private replay(playing: PlayingState, runs: readonly QueuedRun[]) {
        return replayRuns(playing, runs, this.paramResolver());
    }

    /**
     * Takes `senderId`'s runs out of the update waiting for its bar, which
     * plays buffer `scheduled`. Everyone else's runs in it are owed. An update
     * that plays the same without them stays queued.
     */
    cancel(
        senderId: string,
        scheduled: string | null,
        now: number,
    ): CancelledRuns {
        const others = (runs: readonly QueuedRun[]) =>
            runs.filter((r) => r.senderId !== senderId);
        const owed = others(this.owed);
        if (owed.length < this.owed.length) {
            this.owed = owed;
            this.requeue = null;
            return { changed: true, outcome: 'cancelled', restored: null };
        }
        const queued = this.waiting(now);
        if (!queued?.runs.some((r) => r.senderId === senderId)) {
            return { changed: false, outcome: 'none', restored: null };
        }
        const kept = this.replay(queued.playing, others(queued.runs));
        const all = this.replay(queued.playing, queued.runs);
        if (
            kept.runs.length > 0 &&
            kept.bufferPath === scheduled &&
            playsTheSame(kept.slots, all.slots)
        ) {
            queued.runs = kept.runs;
            return { changed: false, outcome: 'cancelled', restored: null };
        }
        if (this.landingMs() - now < PLAY_START_LEAD_MS) {
            return { changed: false, outcome: 'late', restored: null };
        }
        this.queued = null;
        this.owed = kept.runs;
        return {
            changed: true,
            outcome: 'cancelled',
            restored: queued.playing,
        };
    }

    /** The run that queues the owed ones again: their merge, with no new text. */
    prepareOwed(committed: PlayingState): {
        path: string;
        prepared: PreparedRun;
    } {
        const { bufferPath, runs, slots } = this.replay(committed, this.owed);
        const registry = new SlotRegistry();
        registry.commit(slots);
        const runSource = assembleCommittedSource(topoOrderCommitted(slots));
        const prepared: PreparedRun = {
            effectiveTargetSet: new Set(),
            registry,
            runSource,
            tree: parseTree(runSource),
        };
        this.requeue = { prepared, runs };
        return { path: bufferPath ?? '', prepared };
    }

    /** `committed` with the owed runs in it, when that plays buffer `path`. */
    registryWithOwed(
        path: string,
        committed: PlayingState,
    ): SlotRegistry | null {
        if (this.owed.length === 0) {
            return null;
        }
        const { bufferPath, slots } = this.replay(committed, this.owed);
        if (bufferPath !== path) {
            return null;
        }
        const registry = new SlotRegistry();
        registry.commit(slots);
        return registry;
    }

    /**
     * Every run the commit of `prepared` holds: those still waiting for their
     * bar, the owed ones, and its own `run`. The owed ones are owed no longer.
     */
    takeRuns(prepared: PreparedRun, run: QueuedRun): readonly QueuedRun[] {
        const runs =
            this.requeue?.prepared === prepared
                ? this.requeue.runs
                : [...(this.queued?.runs ?? []), ...this.owed, run];
        this.forgetOwed();
        return runs;
    }

    setQueued(queued: QueuedUpdate | null): void {
        this.queued = queued;
    }

    /**
     * Commits a control edit into what plays until the update lands: the
     * engines play the control already, so it stays if the update is cancelled.
     */
    applyControl(
        path: string,
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): void {
        const playing = this.queued?.playing;
        if (playing?.bufferPath !== path) {
            return;
        }
        const committed = commitControlToRegistry(
            playing.registry,
            intent,
            options,
        );
        if (committed) {
            playing.lastPlayback = withControl(
                playing.lastPlayback,
                path,
                committed,
                intent,
                options,
            );
        }
    }

    remapPath(oldPath: string, newPath: string): void {
        this.owed = remapRuns(this.owed, oldPath, newPath);
        if (!this.queued) {
            return;
        }
        const { playing } = this.queued;
        this.queued.runs = remapRuns(this.queued.runs, oldPath, newPath);
        if (playing.bufferPath !== null) {
            playing.bufferPath = remapPath(
                playing.bufferPath,
                oldPath,
                newPath,
            );
        }
        playing.lastPlayback = remapPlayback(
            playing.lastPlayback,
            oldPath,
            newPath,
        );
    }

    deletePath(path: string): void {
        if (this.queued && involvesPath(this.queued, path)) {
            this.queued = null;
        }
        if (this.owed.some((r) => matchesOrUnder(r.bufferPath, path))) {
            this.forgetOwed();
        }
    }
}
