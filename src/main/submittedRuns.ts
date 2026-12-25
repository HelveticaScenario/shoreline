import type { DslExecuteRequest } from '../shared/ipcTypes';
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

/** A run from when its text is read until the engine takes its patch. */
export interface StartedRun {
    readonly request: DslExecuteRequest;
    /** Its text, with each control edit made to its buffer's patch since. */
    source: string;
    readonly sourceId: string | null;
    /** The engine makes every control edit after this stamp over its patch. */
    readonly stamp: number;
}

/**
 * Each update submitted to the engine and what it plays. Control edits the
 * engine applies live are written into them, so they always hold what the
 * engine plays.
 */
export class SubmittedRuns {
    /** The update that plays, once one does, and those submitted since. */
    private runs: (PlayedPatch & { run: SubmittedRun })[] = [];
    /** The latest run started, until the engine takes a patch. */
    private started: StartedRun | null = null;

    /** The update that plays. The engine never goes back to one before it. */
    private playing(
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ) {
        const index = this.runs.findLastIndex(
            ({ updateId }) =>
                updateId <= lastAppliedUpdateId &&
                updateId !== lastCancelledUpdateId,
        );
        if (index === -1) {
            return undefined;
        }
        this.runs = this.runs.slice(index);
        return this.runs[0];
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
     * Writes a control edit the engine applied live to buffer `sourceId`'s
     * patch into it and into the runs of that buffer on their way, which the
     * engine plays with the edit too once they apply. An edit of a patch that
     * no longer plays changes nothing.
     */
    applyLiveControl(
        sourceId: string | null,
        intent: SemanticControlIntent,
        options: PlayingControlOptions,
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): void {
        const playing = this.playing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        if (playing?.sourceId !== sourceId) {
            return;
        }
        for (const each of [...this.runs, this.started]) {
            if (each?.sourceId === sourceId) {
                each.source =
                    withControlPlaying(each.source, intent, options) ??
                    each.source;
            }
        }
    }

    /** Starts the run of `request`, whose text was read at `stamp`. */
    start(request: DslExecuteRequest, stamp: number): StartedRun {
        const { source, sourceId = null } = request;
        this.started = { request, source, sourceId, stamp };
        return this.started;
    }

    /**
     * Notes that the engine took `run`, of `source` in `sourceId`'s buffer,
     * as update `updateId`. One run compiles at a time, so none does then.
     */
    record(
        sourceId: string | undefined,
        source: string,
        run: SubmittedRun,
        updateId: number,
    ): void {
        this.started = null;
        this.runs.push({ run, source, sourceId: sourceId ?? null, updateId });
    }

    /** The engine holds no patch any more. */
    clear(): void {
        this.runs = [];
        this.started = null;
    }
}
