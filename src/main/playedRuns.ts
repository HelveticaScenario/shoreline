import type { Synthesizer } from '@modular/core';
import type { CommittedSlots, PlayedSubmission } from './committedSlots';

/** How often runs still waiting on the engine are looked at while someone listens. */
const WAITING_POLL_MS = 250;

/**
 * Called with what plays each time it changes; null once nothing does.
 * `revised` is true when a control edit made the change, false when a run
 * landed or the engine stopped.
 */
export type PlayedListener = (
    played: PlayedSubmission | null,
    revised: boolean,
) => void;

/**
 * Tells listeners when the source or buffer of what the engine plays changes.
 * Whoever changes `committedSlots` says so through this class, which reads
 * which run landed from the update ids the engine reports.
 */
export class PlayedRuns {
    private readonly listeners = new Set<PlayedListener>();
    /** What plays as listeners last heard it. */
    private heard: Pick<PlayedSubmission, 'source' | 'sourceId'> | null = null;
    private poll: ReturnType<typeof setInterval> | null = null;

    constructor(
        private readonly committedSlots: CommittedSlots,
        private readonly synth: Pick<Synthesizer, 'getTransportState'>,
    ) {}

    /** The patch the engine plays, or null when it plays no run. */
    played(): PlayedSubmission | null {
        this.check(false);
        return this.playedNow();
    }

    /** Calls `listener` on every change until the returned function is called. */
    watchPlayed(listener: PlayedListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
            if (this.listeners.size === 0) {
                this.stopPolling();
            }
        };
    }

    /** Notes a newly recorded run, heard once it lands. */
    submitted(): void {
        this.check(false);
        if (this.listeners.size > 0 && this.isWaiting()) {
            this.poll ??= setInterval(() => this.check(false), WAITING_POLL_MS);
        }
    }

    /**
     * Runs `edit`, which commits a control edit into the recorded runs. A run
     * that landed before it is heard first, as a change of its own.
     */
    revise(edit: () => void): void {
        this.check(false);
        edit();
        this.notify(true);
    }

    /**
     * Runs `clear`, which stops the engine or empties it. A run that landed
     * before it is heard first.
     */
    clear(clear: () => void): void {
        this.check(false);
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

    private check(revised: boolean): void {
        if (this.poll && !this.isWaiting()) {
            this.stopPolling();
        }
        this.notify(revised);
    }

    private stopPolling(): void {
        if (this.poll) {
            clearInterval(this.poll);
            this.poll = null;
        }
    }

    private notify(revised: boolean): void {
        if (this.listeners.size === 0) {
            return;
        }
        const played = this.playedNow();
        const { heard } = this;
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
}
