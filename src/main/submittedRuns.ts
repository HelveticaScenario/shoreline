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
    /** Whether it waits for its bar. */
    waiting: boolean;
}

/** A run from when its text is read until the engine takes its patch. */
export interface StartedRun {
    /** Its text alone while its patch is staged ahead of it. */
    readonly request: DslExecuteRequest;
    /** Its text, with each control edit made to its buffer's patch since. */
    source: string;
    /** The engine makes every control edit after this stamp over its patch. */
    readonly stamp: number;
}

interface SubmittedUpdate extends PlayedPatch {
    run: SubmittedRun;
    /** Whether the engine holds it for its bar rather than play it at once. */
    held: boolean;
}

/**
 * Each update submitted to the engine and what it plays. Control edits the
 * engine applies live are written into them, so they always hold what the
 * engine plays.
 */
export class SubmittedRuns {
    /** The update that plays, once one does, and those submitted since. */
    private runs: SubmittedUpdate[] = [];
    /** The latest run started, until the engine takes a patch. */
    private started: (StartedRun & { sourceId: string | null }) | null = null;
    /** The run whose patch a session has built, or builds, ahead of it. */
    private staged: (StartedRun & { startedAt: number }) | null = null;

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
                ? [
                      {
                          ...each,
                          waiting:
                              each.held && each.updateId > lastAppliedUpdateId,
                      },
                  ]
                : [],
        );
    }

    /**
     * Whether the engine makes a control edit sent now in the patch of buffer
     * `sourceId`: the one that plays, unless an update that waits for no bar
     * has been sent to replace it.
     */
    takesEdits(
        sourceId: string | null,
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
    ): boolean {
        const edited = this.runs.findLast(
            ({ held, updateId }) =>
                !held ||
                (updateId <= lastAppliedUpdateId &&
                    updateId !== lastCancelledUpdateId),
        );
        return edited?.sourceId === sourceId;
    }

    /**
     * Writes a control edit the engine applied live to buffer `sourceId`'s
     * patch at `madeAt` into it and into the runs of that buffer on their way,
     * which the engine plays with the edit too once they apply. An edit of a
     * patch that no longer plays changes nothing.
     */
    applyLiveControl(
        sourceId: string | null,
        intent: SemanticControlIntent,
        options: PlayingControlOptions,
        lastAppliedUpdateId: number,
        lastCancelledUpdateId: number,
        madeAt = Date.now(),
    ): void {
        const playing = this.playing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        if (playing?.sourceId !== sourceId) {
            return;
        }
        const { runs, staged, started } = this;
        for (const each of [
            ...[...runs, started].filter((run) => run?.sourceId === sourceId),
            // The window tells of a move once it settles, so one made before
            // the staging can come after it.
            staged && staged.startedAt <= madeAt ? staged : null,
        ]) {
            if (each) {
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

    /** Starts staging the patch of `source`, read at `stamp`, ahead of its run. */
    stage(source: string, stamp: number): StartedRun {
        const startedAt = Date.now();
        this.staged = { request: { source }, source, stamp, startedAt };
        return this.staged;
    }

    /** Ends the staging, as its run commits it or it is dropped. */
    unstage(): void {
        this.staged = null;
    }

    /**
     * Notes that the engine took `run`, of `source` in `sourceId`'s buffer,
     * as update `updateId`, `held` for its bar or not. One run compiles at a
     * time, so none does then.
     */
    record(
        sourceId: string | undefined,
        source: string,
        run: SubmittedRun,
        updateId: number,
        held: boolean,
    ): void {
        this.started = null;
        this.runs.push({
            held,
            run,
            source,
            sourceId: sourceId ?? null,
            updateId,
        });
    }

    /** The engine holds no patch any more. */
    clear(): void {
        this.runs = [];
        this.started = null;
        this.staged = null;
    }
}
