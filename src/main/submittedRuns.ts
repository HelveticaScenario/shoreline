import {
    withControlPlaying,
    type PlayingControlOptions,
} from '../shared/playingControls';
import type { SemanticControlIntent } from '../shared/sessionTypes';
import type { ExecutedPatch } from './dsl/patchExecution';

/** What a run submitted, from which its result for the renderer is made. */
export interface SubmittedRun {
    executed: ExecutedPatch;
    moduleIdRemap: Record<string, string>;
}

/** The patch an update plays, and the buffer it was run from. */
export interface PlayedPatch {
    source: string;
    sourceId: string | null;
    updateId: number;
}

/** An update the engine plays or holds for its bar. */
export interface StandingSubmission extends PlayedPatch {
    run: SubmittedRun;
    /** Whether the engine has yet to apply it. */
    waiting: boolean;
}

/** Runs older than this can no longer be the latest one standing. */
const MAX_RUNS = 16;

/**
 * Each update submitted to the engine and what it plays. Control edits the
 * engine applies live are written into them, so they always hold what the
 * engine plays.
 */
export class SubmittedRuns {
    private runs: readonly (PlayedPatch & { run: SubmittedRun })[] = [];

    private playing(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ) {
        return this.runs.findLast(
            ({ updateId }) =>
                updateId <= lastAppliedUpdateId &&
                updateId !== lastCancelledUpdateId,
        );
    }

    /**
     * The latest update the engine has applied, given the last update ids it
     * reports applied and cancelled, or null when none has.
     */
    played(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): PlayedPatch | null {
        const playing = this.playing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        if (!playing) {
            return null;
        }
        const { source, sourceId, updateId } = playing;
        return { source, sourceId, updateId };
    }

    /**
     * The update the engine plays and then the one it holds, given the last
     * update ids it reports applied and cancelled.
     */
    standing(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): StandingSubmission[] {
        const playing = this.playing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        // A submission discards the queued one before it, so only the latest
        // can still wait.
        const latest = this.runs.at(-1);
        return [...new Set([playing, latest])].flatMap((each) =>
            each && each.updateId !== lastCancelledUpdateId
                ? [{ ...each, waiting: each.updateId > lastAppliedUpdateId }]
                : [],
        );
    }

    /**
     * Writes a control edit the engine applied live into the playing update and
     * the queued ones of its buffer, which the engine plays with the edit too
     * once they apply.
     */
    applyLiveControl(
        intent: SemanticControlIntent,
        options: PlayingControlOptions,
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): void {
        const playing = this.playing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        if (!playing) {
            return;
        }
        this.runs = this.runs.map((each) =>
            each.sourceId === playing.sourceId &&
            each.updateId >= playing.updateId
                ? {
                      ...each,
                      source:
                          withControlPlaying(each.source, intent, options) ??
                          each.source,
                  }
                : each,
        );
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
        this.runs = [
            ...this.runs,
            { run, source, sourceId: sourceId ?? null, updateId },
        ].slice(-MAX_RUNS);
    }

    /** The engine holds no patch any more. */
    clear(): void {
        this.runs = [];
    }
}
