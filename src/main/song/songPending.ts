import type { TranspileResult } from '@shoreline/lang';
import type { SongMidiEvent } from '../../shared/song/songMidi';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import type { MainToSongMessage, SongToMainMessage } from '../../song/protocol';
import { positionOf, type Active } from './songActive';
import type { Arrangement } from './songArrangement';
import type { ClockReading } from './songClock';

/** A message of the conductor past its liveness answers. */
export type ConductorMessage = Exclude<SongToMainMessage, { type: 'pong' }>;

/** A MIDI event at song bar `song`, which a run hears once it knows where that is in its arrangement. */
export interface DeferredMidi {
    event: SongMidiEvent;
    song: number;
}

/**
 * How a run's evaluation went: why it failed, or the slots its `scope(...)`
 * named and, for a seek, the arrangement bar of the cue it reached and the
 * MIDI events that came on the way, for it to hear once it landed.
 */
export interface Evaluated {
    refusal: SongStartRefusal | null;
    scopes: string[];
    at: number | null;
    deferred: DeferredMidi[];
}

interface PendingRun {
    run: Arrangement;
    active: Active;
    scopes: string[];
    /** A seek's: its arrangement starts where it lands, unknown until then. */
    deferred: DeferredMidi[] | null;
    settle: (refusal: SongStartRefusal | null, at?: number) => void;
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
     * song `active`, and resolves once it caught up or failed. With `seek`,
     * a line of the script, the run plays to its cue there, hearing none
     * of the song's presses. A run over a map Run from Cursor began replays
     * the way there as the seek went.
     */
    evaluate(
        active: Active,
        run: Arrangement,
        compiled: Extract<TranspileResult, { status: 'ok' }>,
        reading: ClockReading,
        seek: number | null = null,
    ): Promise<Evaluated> {
        return new Promise((resolve) => {
            const scopes: string[] = [];
            const deferred = seek === null ? null : [];
            this.runs.set(run.runId, {
                active,
                deferred,
                run,
                scopes,
                settle: (refusal, at) =>
                    resolve({
                        at: at ?? null,
                        deferred: deferred ?? [],
                        refusal,
                        scopes,
                    }),
            });
            const { landed } = run.time;
            this.post({
                beatsPerBar: reading.beatsPerBar,
                code: compiled.jsCode,
                position: run.playhead(positionOf(active, reading)),
                presses: seek === null ? [...active.presses] : [],
                runId: run.runId,
                sourceMap: compiled.sourceMapText,
                type: 'run',
                ...(seek === null ? {} : { seek: { line: seek } }),
                ...(seek === null && landed !== null ? { landed } : {}),
            });
        });
    }

    /** The runs of song `active` still catching up, but seeks. */
    of(active: Active): Arrangement[] {
        return [...this.runs.values()].flatMap((pending) =>
            pending.active === active && pending.deferred === null
                ? [pending.run]
                : [],
        );
    }

    /** Keeps `midi` for each seek of song `active` still on its way, which hears it once it lands. */
    defer(active: Active, midi: DeferredMidi): void {
        for (const pending of this.runs.values()) {
            if (pending.active === active) {
                pending.deferred?.push(midi);
            }
        }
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
                this.runs.delete(msg.runId);
                pending.settle(null, msg.at);
                return true;
            case 'error':
                this.runs.delete(msg.runId);
                pending.settle({
                    message: msg.message,
                    ...(msg.line === undefined ? {} : { line: msg.line }),
                });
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
