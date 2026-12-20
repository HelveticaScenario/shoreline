/**
 * Messages between Main and the song's conductor (`shoreline-song`). Times
 * are song bars from the bar the song started on. Every message of a run
 * names it, and either side drops those of a run it no longer runs.
 */

import type { SongMidiBinding, SongMidiEvent } from '../shared/song/songMidi';

/** What a cue or a launch plays, as the script passed it. */
export type CueRef = string | Readonly<Record<string, string>>;

/** A cue begins this many bars before the one before it ends. */
export const EMIT_AHEAD = 2;

/** `loopUntil` decides whether to play another pass this many bars before it would begin. */
export const DECIDE_AHEAD = 1;

/**
 * A `loopUntil` decision waits this many bars past its bar before it reads
 * the presses stamped before that bar, so one that reaches the conductor
 * late, from a guest, still counts.
 */
export const DECIDE_GRACE = 0.25;

/** A press of a note the song listened to, at song bar `position`. */
export interface SongPress {
    event: SongMidiEvent;
    position: number;
}

export type MainToSongMessage =
    /**
     * Runs `code`, the compiled song, with the playhead at `position` and
     * `beatsPerBar` beats in a bar. `presses` are those the song heard so
     * far, which the run's `loopUntil`s read as they catch up.
     */
    | {
          type: 'run';
          runId: number;
          code: string;
          sourceMap: string;
          position: number;
          beatsPerBar: number;
          presses: SongPress[];
      }
    /** The playhead of run `runId` moved to `position`, in bars of `beatsPerBar` beats. */
    | { type: 'clock'; runId: number; position: number; beatsPerBar: number }
    /**
     * A MIDI event run `runId` listens to, pressed or turned at song bar
     * `position`; its handlers run, and a `queue(...)` in them launches from
     * there.
     */
    | { type: 'midi'; runId: number; event: SongMidiEvent; position: number }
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
    /** The notes and controllers run `runId` listens to now, each once. */
    | { type: 'listen'; runId: number; bindings: SongMidiBinding[] }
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
     * `queue(...)` launches `ref` at the next bar or beat from song bar
     * `from`, for `bars`, or until the arrangement's next cue without them.
     * `replayed`: `arrange()` made it while the run caught up with the
     * playhead, so it repeats a launch of the song the run takes over.
     */
    | {
          type: 'launch';
          runId: number;
          ref: CueRef;
          on: 'nextBar' | 'nextBeat';
          bars?: number;
          from: number;
          line: number;
          replayed?: true;
      }
    /** `arrange()` returned; the run still takes launches. */
    | { type: 'ended'; runId: number }
    /** A MIDI handler threw, at `line` of the song script when known; the run plays on. */
    | { type: 'handlerError'; runId: number; message: string; line?: number }
    /** Every MIDI handler that threw has since run without an error. */
    | { type: 'handlersRecovered'; runId: number }
    /** The script threw, at `line` of the song script when known. */
    | { type: 'error'; runId: number; message: string; line?: number };
