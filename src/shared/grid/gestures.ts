/**
 * What a grid's presses ask of the selected `$grid`. `loop` picks the entry of
 * a `<…>` step that an edit changes; on a plain step it is ignored. Notes are
 * written as the steps write them: degrees in key, else note names. `struct`
 * edits a note-mode `$grid`'s struct in place of its steps.
 */

export type GridGesture =
    /** Turn a step on or off: a note-mode step, a step of a kit lane, or a
     *  struct step. */
    | {
          type: 'toggle';
          step: number;
          lane?: number;
          loop?: number;
          struct?: boolean;
      }
    /** Note mode: play `notes` together on each of `steps`; none turns them
     *  off. */
    | { type: 'notes'; steps: number[]; notes: string[]; loop?: number }
    /** Note mode: hold step `from` through step `to`. */
    | { type: 'tie'; from: number; to: number }
    /** The steps the sequence, a kit lane, or the struct loops over. */
    | { type: 'length'; length: number; lane?: number; struct?: boolean }
    /** The steps the sequence, the struct, a kit lane, or with no lane
     *  every kit lane, plays to a cycle. */
    | { type: 'speed'; stepsPerCycle: number; lane?: number; struct?: boolean }
    /** Note mode: the key's root (a pitch class), the root's octave, the
     *  scale, and whether the steps are degrees of it. */
    | {
          type: 'key';
          root?: number;
          octave?: number;
          scale?: string;
          inKey?: boolean;
      };

/** A key played live on tab `id`: the MIDI note `key`, or on a kit the lane
 *  `key`, sounding from its press (`on`) until its release. */
export interface LiveNote {
    id: string;
    key: number;
    kit: boolean;
    on: boolean;
}
