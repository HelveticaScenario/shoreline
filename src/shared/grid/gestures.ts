/**
 * What a grid's presses ask of the selected `$grid`. `loop` picks the entry of
 * a `<…>` step that an edit changes; on a plain step it is ignored. Notes are
 * written as the steps write them: degrees in key, else note names.
 */

export type GridGesture =
    /** Turn a step on or off: a note-mode step, or a step of a kit lane. */
    | { type: 'toggle'; step: number; lane?: number; loop?: number }
    /** Note mode: play `notes` together on each of `steps`; none turns them
     *  off. */
    | { type: 'notes'; steps: number[]; notes: string[]; loop?: number }
    /** Note mode: hold step `from` through step `to`. */
    | { type: 'tie'; from: number; to: number }
    /** The steps the sequence, or a kit lane, loops over. */
    | { type: 'length'; length: number; lane?: number }
    /** Note mode: the key's root (a pitch class), the root's octave, the
     *  scale, and whether the steps are degrees of it. */
    | {
          type: 'key';
          root?: number;
          octave?: number;
          scale?: string;
          inKey?: boolean;
      };
