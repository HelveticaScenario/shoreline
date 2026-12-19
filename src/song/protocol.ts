/**
 * Messages between Main and the song's conductor (`shoreline-song`). Times
 * are song bars from the bar the song started on. Every message of a run
 * names it, and either side drops those of a run it no longer runs.
 */

/** What a cue or a jump plays, as the script passed it. */
export type CueRef = string | Readonly<Record<string, string>>;

/** A cue begins this many bars before the one before it ends. */
export const EMIT_AHEAD = 2;

export type MainToSongMessage =
    /**
     * Runs `code`, the compiled song, with the playhead at `position` and
     * `beatsPerBar` beats in a bar.
     */
    | {
          type: 'run';
          runId: number;
          code: string;
          sourceMap: string;
          position: number;
          beatsPerBar: number;
      }
    /** The playhead of run `runId` moved to `position`, in bars of `beatsPerBar` beats. */
    | { type: 'clock'; runId: number; position: number; beatsPerBar: number }
    /** Ends run `runId`: its pending awaits reject and it sends nothing more. */
    | { type: 'abort'; runId: number }
    | { type: 'ping'; id: number }
    | { type: 'shutdown' };

export type SongToMainMessage =
    | { type: 'pong'; id: number }
    /**
     * Run `runId` evaluated and caught up with the playhead without an
     * error; one that fails sends `error` instead.
     */
    | { type: 'started'; runId: number }
    /** `scope(...)` named these slots. */
    | { type: 'scope'; runId: number; slots: string[] }
    /** Cue `index` of the run plays `ref` for `bars` from song bar `at`. */
    | {
          type: 'cue';
          runId: number;
          index: number;
          at: number;
          bars: number;
          ref: CueRef;
          line: number;
      }
    /**
     * `queue(...)` jumps to `ref` at the next bar or beat from song bar
     * `from`, the run's time when it called; the run ends there.
     */
    | {
          type: 'jump';
          runId: number;
          ref: CueRef;
          on: 'nextBar' | 'nextBeat';
          from: number;
          line: number;
      }
    /** `arrange()` returned. */
    | { type: 'ended'; runId: number }
    /** The script threw, at `line` of the song script when known. */
    | { type: 'error'; runId: number; message: string; line?: number };
