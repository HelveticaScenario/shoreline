/**
 * Messages between Main and the song's conductor (`shoreline-song`). Times
 * are arrangement bars, the time the script sees, unless named song bars:
 * bars from the bar the song started on. Every message of a run names it,
 * and either side drops those of a run it no longer runs.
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

/**
 * A seek runs past this many cues at most before it gives up on reaching
 * its line.
 */
export const SEEK_MAX_CUES = 10_000;

/** A press of a note the song listened to, at arrangement bar `position` and song bar `song`. */
export interface SongPress {
    event: SongMidiEvent;
    position: number;
    song: number;
}

export type MainToSongMessage =
    /**
     * Runs `code`, the compiled song, with the playhead at `position` and
     * `beatsPerBar` beats in a bar. `presses` are those the song heard so
     * far, which the run's `loopUntil`s read as they catch up. With `seek`,
     * `position` aside, the run plays from its start until it first emits a
     * cue or `arrange()` launch on `line` of the song script, each
     * `loopUntil` over a note ending after one pass, and stands there.
     * `landed`: the run replays a song that Run from Cursor started at
     * that arrangement bar, so each `loopUntil` over a note deciding by
     * then ends after one pass again, as it did on the way there.
     */
    | {
          type: 'run';
          runId: number;
          code: string;
          sourceMap: string;
          position: number;
          beatsPerBar: number;
          presses: SongPress[];
          seek?: { line: number };
          landed?: number;
      }
    /** The playhead of run `runId` moved to `position`, in bars of `beatsPerBar` beats. */
    | { type: 'clock'; runId: number; position: number; beatsPerBar: number }
    /**
     * A MIDI event run `runId` listens to, pressed or turned at `position`,
     * song bar `song`; its handlers run, and a `queue(...)` in them launches
     * from there.
     */
    | {
          type: 'midi';
          runId: number;
          event: SongMidiEvent;
          position: number;
          song: number;
      }
    /** Ends run `runId`: its pending awaits reject and it sends nothing more. */
    | { type: 'abort'; runId: number }
    | { type: 'ping'; id: number }
    | { type: 'shutdown' };

export type SongToMainMessage =
    | { type: 'pong'; id: number }
    /**
     * Run `runId` evaluated and caught up with the playhead without an
     * error, or a seek reached the cue on its line, which starts at `at`;
     * one that fails sends `error` instead.
     */
    | { type: 'started'; runId: number; at?: number }
    /** The notes and controllers run `runId` listens to now, each once. */
    | { type: 'listen'; runId: number; bindings: SongMidiBinding[] }
    /** `scope(...)` named these slots. */
    | { type: 'scope'; runId: number; slots: string[] }
    /** Cue `index` of the run plays `ref` for `bars` from `at`. */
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
     * `queue(...)` launches `ref` at the next bar or beat from `from`, for
     * `bars`, or until the arrangement's next cue without them. A MIDI
     * handler's launch names `pressed`, the song bar of its press, which it
     * launches from. `replayed`: `arrange()` made it while the run caught
     * up with the playhead, so it repeats a launch of the song the run
     * takes over.
     */
    | {
          type: 'launch';
          runId: number;
          ref: CueRef;
          on: 'nextBar' | 'nextBeat';
          bars?: number;
          from: number;
          pressed?: number;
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
