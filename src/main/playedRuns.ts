import type { Synthesizer } from '@modular/core';
import type {
    CommittedSlots,
    PlayedSubmission,
    StandingSubmission,
} from './committedSlots';

/** How often runs still waiting on the engine are looked at. */
const WAITING_POLL_MS = 250;

/**
 * Called with what plays each time it changes or a run lands; null once nothing does.
 * `revised` is true when a control edit made the change, false when a run
 * landed or the engine stopped.
 */
export type PlayedListener = (
    played: PlayedSubmission | null,
    revised: boolean,
) => void;

/**
 * Tells listeners when a run lands and when a control edit changes what plays.
 * Whoever changes `committedSlots` says so through this class, which reads
 * which run landed from the update ids the engine reports.
 */
export class PlayedRuns {
    private readonly listeners: PlayedListener[] = [];
    /** What plays as listeners last heard it. */
    private heard: Pick<PlayedSubmission, 'source' | 'updateId'> | null = null;
    private poll: ReturnType<typeof setInterval> | null = null;

    constructor(
        private readonly committedSlots: CommittedSlots,
        private readonly synth: Pick<Synthesizer, 'getTransportState'>,
    ) {}

    /** Tells listeners of a run that landed since what plays was last read. */
    check(): void {
        if (this.poll && !this.isWaiting()) {
            this.stopPolling();
        }
        this.notify(false);
    }

    /** The run the engine holds for its bar, or null when none will change what plays. */
    waiting(): StandingSubmission | null {
        const standing = this.committedSlots.standing(...this.updateIds());
        const held = standing.find(({ waiting }) => waiting);
        const played = this.playedNow();
        return held &&
            (held.source !== played?.source ||
                held.sourceId !== played.sourceId)
            ? held
            : null;
    }

    /** Calls `listener` on every change. */
    watchPlayed(listener: PlayedListener): void {
        this.listeners.push(listener);
    }

    /** Notes a newly recorded run, heard once it lands. */
    submitted(): void {
        this.check();
        if (this.isWaiting()) {
            this.poll ??= setInterval(() => this.check(), WAITING_POLL_MS);
        }
    }

    /**
     * Runs `edit`, which commits a control edit into the recorded runs. A run
     * that landed before it is heard first, as a change of its own.
     */
    revise(edit: () => void): void {
        this.check();
        edit();
        this.notify(true);
    }

    /**
     * Runs `clear`, which stops the engine or empties it. A run that landed
     * before it is heard first.
     */
    clear(clear: () => void): void {
        this.check();
        clear();
        this.stopPolling();
        this.notify(false);
    }

    private updateIds(): [applied: number, cancelled: number] {
        const { lastAppliedUpdateId, lastCancelledUpdateId } =
            this.synth.getTransportState();
        return [lastAppliedUpdateId, lastCancelledUpdateId];
    }

    private playedNow(): PlayedSubmission | null {
        return this.committedSlots.played(...this.updateIds());
    }

    private isWaiting(): boolean {
        return this.committedSlots
            .standing(...this.updateIds())
            .some(({ waiting }) => waiting);
    }

    private stopPolling(): void {
        if (this.poll) {
            clearInterval(this.poll);
            this.poll = null;
        }
    }

    private notify(revised: boolean): void {
        const played = this.playedNow();
        const { heard } = this;
        if (
            played?.source === heard?.source &&
            played?.updateId === heard?.updateId
        ) {
            return;
        }
        this.heard = played && {
            source: played.source,
            updateId: played.updateId,
        };
        for (const listener of this.listeners) {
            listener(played, revised);
        }
    }
}
