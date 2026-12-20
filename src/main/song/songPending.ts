import type { TranspileResult } from '@shoreline/lang';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import type { MainToSongMessage, SongToMainMessage } from '../../song/protocol';
import { positionOf, type Active } from './songActive';
import type { Arrangement } from './songArrangement';
import type { ClockReading } from './songClock';

/** A message of the conductor past its liveness answers. */
export type ConductorMessage = Exclude<SongToMainMessage, { type: 'pong' }>;

/** How a run's evaluation went: why it failed, or the slots its `scope(...)` named. */
export interface Evaluated {
    refusal: SongStartRefusal | null;
    scopes: string[];
}

interface PendingRun {
    run: Arrangement;
    active: Active;
    scopes: string[];
    settle: (refusal: SongStartRefusal | null) => void;
}

/**
 * The runs sent to the conductor that have not yet caught up with the
 * playhead. The song that plays plays on meanwhile; a run that fails on the
 * way never replaces it.
 */
export class PendingRuns {
    private readonly runs = new Map<number, PendingRun>();

    constructor(private readonly post: (msg: MainToSongMessage) => void) {}

    /**
     * Sends `run`, compiled as `compiled`, to start at `reading` over the
     * song `active`, and resolves once it caught up or failed.
     */
    evaluate(
        active: Active,
        run: Arrangement,
        compiled: Extract<TranspileResult, { status: 'ok' }>,
        reading: ClockReading,
    ): Promise<Evaluated> {
        return new Promise((resolve) => {
            const scopes: string[] = [];
            this.runs.set(run.runId, {
                active,
                run,
                scopes,
                settle: (refusal) => resolve({ refusal, scopes }),
            });
            this.post({
                beatsPerBar: reading.beatsPerBar,
                code: compiled.jsCode,
                position: positionOf(active, reading),
                presses: [...active.presses],
                runId: run.runId,
                sourceMap: compiled.sourceMapText,
                type: 'run',
            });
        });
    }

    /** The runs of song `active` still catching up. */
    of(active: Active): Arrangement[] {
        return [...this.runs.values()].flatMap((pending) =>
            pending.active === active ? [pending.run] : [],
        );
    }

    /** The pending run `runId` and its song, or null. */
    get(runId: number): { run: Arrangement; active: Active } | null {
        return this.runs.get(runId) ?? null;
    }

    /**
     * Takes `msg` when it settles a pending run or names its scope; returns
     * whether it did.
     */
    take(msg: ConductorMessage): boolean {
        const pending = this.runs.get(msg.runId);
        if (!pending) {
            return false;
        }
        switch (msg.type) {
            case 'scope':
                pending.scopes.push(...msg.slots);
                return true;
            case 'started':
            case 'error':
                this.runs.delete(msg.runId);
                pending.settle(
                    msg.type === 'started'
                        ? null
                        : {
                              message: msg.message,
                              ...(msg.line === undefined
                                  ? {}
                                  : { line: msg.line }),
                          },
                );
                return true;
            default:
                return false;
        }
    }

    /** The conductor lost every run: each pending one fails with `reason`. */
    lost(reason: string): void {
        for (const pending of this.runs.values()) {
            pending.settle({ message: reason });
        }
        this.runs.clear();
    }
}
