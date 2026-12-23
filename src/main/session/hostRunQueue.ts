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
    playsTheSame,
    remapPlayback,
    remapRuns,
    replayRuns,
    runsWithControl,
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
     * wait here to be queued again, and any run committed first carries them.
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

    /** `committed` with the owed runs in it. */
    private withOwed(committed: PlayingState): {
        bufferPath: string | null;
        registry: SlotRegistry;
    } {
        const { bufferPath, slots } = this.replay(committed, this.owed);
        const registry = new SlotRegistry();
        registry.commit(slots);
        return { bufferPath, registry };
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

    /** The run that queues the owed ones again: their merge, with no new text. */
    prepareOwed(committed: PlayingState): {
        path: string;
        prepared: PreparedRun;
    } {
        const { bufferPath, registry } = this.withOwed(committed);
        const runSource = assembleCommittedSource(
            topoOrderCommitted(registry.snapshots),
        );
        return {
            path: bufferPath ?? '',
            prepared: {
                effectiveTargetSet: new Set(),
                registry,
                runSource,
                tree: parseTree(runSource),
            },
        };
    }

    /** `committed` with the owed runs in it, when that plays buffer `path`. */
    registryWithOwed(
        path: string,
        committed: PlayingState,
    ): SlotRegistry | null {
        if (this.owed.length === 0) {
            return null;
        }
        const { bufferPath, registry } = this.withOwed(committed);
        return bufferPath === path ? registry : null;
    }

    /**
     * Every run a commit holds: those still waiting for their bar, the owed
     * ones, which are owed no longer, and its own `run` if it has one.
     */
    takeRuns(run: QueuedRun | null): readonly QueuedRun[] {
        const runs = [
            ...(this.queued?.runs ?? []),
            ...this.owed,
            ...(run ? [run] : []),
        ];
        this.forgetOwed();
        return runs;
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
    applyControl(
        path: string,
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): void {
        this.owed = runsWithControl(this.owed, path, intent, options);
        if (!this.queued) {
            return;
        }
        const { playing, runs } = this.queued;
        this.queued.runs = runsWithControl(runs, path, intent, options);
        if (playing.bufferPath !== path) {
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

    /**
     * Drops the runs of a removed buffer. When it is the one still heard, a
     * cancel leaves nothing playing.
     */
    deletePath(path: string): void {
        const without = (runs: readonly QueuedRun[]) =>
            runs.filter((r) => !matchesOrUnder(r.bufferPath, path));
        this.owed = without(this.owed);
        if (!this.queued) {
            return;
        }
        this.queued.runs = without(this.queued.runs);
        const { bufferPath, clock } = this.queued.playing;
        if (bufferPath !== null && matchesOrUnder(bufferPath, path)) {
            this.queued.playing = {
                bufferPath: null,
                clock,
                lastPlayback: null,
                registry: new SlotRegistry(),
            };
        }
    }
}
