/**
 * What a grid's presses ask of the selected `$grid`. `loop` picks the entry of
 * a `<…>` step that an edit changes; on a plain step it is ignored.
 */

/** A step setting the Params page edits. */
export type StepParam = 'velocity' | 'ratchet' | 'chance';

export type GridGesture =
    /** Note mode: the key last pressed, which new steps take. */
    | { type: 'key'; note: string }
    /** The velocity new steps play at. */
    | { type: 'velocity'; velocity: number }
    /** Turn a step on or off: a note-mode step, or a step of a kit lane. */
    | { type: 'toggle'; step: number; lane?: number; loop?: number }
    /** Note mode: play `notes` together on each of `steps`. */
    | { type: 'notes'; steps: number[]; notes: string[]; loop?: number }
    /** Note mode: hold step `from` through step `to`. */
    | { type: 'tie'; from: number; to: number }
    /** The steps the sequence, or a kit lane, loops over. */
    | { type: 'length'; length: number; lane?: number }
    /** Set a played step's velocity, ratchet or chance; null takes the
     *  setting off, back to its default. */
    | {
          type: 'param';
          param: StepParam;
          step: number;
          value: number | null;
          lane?: number;
          loop?: number;
      }
    /** Make a step play `count` steps in turn, one per loop of its lane
     *  (`<c3 e3>`); 1 makes it a plain step again. */
    | { type: 'loops'; step: number; count: number; lane?: number }
    /** Copy step `from` onto step `to`: in kit mode from lane `fromLane`
     *  onto lane `lane`, as that lane's hit. */
    | {
          type: 'paste';
          from: number;
          to: number;
          fromLane?: number;
          lane?: number;
      }
    /** Copy `count` steps from step `from` on onto those from step `to` on,
     *  of every lane. */
    | { type: 'pastePage'; from: number; to: number; count: number };
