/**
 * What a grid view draws: a `$grid`'s steps, read into cells, and where its
 * lanes are playing. Main builds it from the patch; the guide's diagrams
 * write it by hand, so both draw through the same views.
 */

import type { GridKey } from './scales';

export type GridMode = 'note' | 'kit';

/** One step of a lane. */
export type GridStep =
    | { kind: 'rest' }
    /** `_`: the step before holds through this one. */
    | { kind: 'tie' }
    | {
          kind: 'played';
          notes: string[];
          /** 0–5. */
          velocity: number;
      }
    /** `<…>`: the step each loop of the lane plays, in turn. */
    | { kind: 'loop'; loops: GridStep[] }
    /** A step the grid shows but doesn't take apart. */
    | { kind: 'other' };

export interface GridTab {
    id: string;
    mode: GridMode;
    /** The steps played to a cycle; in kit mode, by a lane until it is given
     *  its own. */
    stepsPerCycle: number;
    /** Kit mode: each lane's steps per cycle. */
    laneSpeeds?: number[];
    /** Note mode: the most notes a step plays at once. */
    lanes: number;
    /** The steps spell accidentals with flats, so keys write flats too. */
    flats: boolean;
    /** Note mode: one lane. Kit mode: a lane per kit hit, null while it has
     *  no voice. */
    voices: (GridStep[] | null)[];
    /** Each lane's steps past its length, which lengthening brings back. */
    ghosts: GridStep[][];
    /** Note mode: the key the pads light. */
    key: GridKey;
    /** Note mode: the steps are degrees of `key`, as in `2` and `4+`; else
     *  they are notes. */
    inKey: boolean;
    /** Note mode: the struct that samples the steps, whose steps are `x` or
     *  rests; none plays every step. */
    struct?: GridStruct;
}

/** A struct's steps, with their own length and speed. */
export interface GridStruct {
    steps: GridStep[];
    ghosts: GridStep[];
    stepsPerCycle: number;
}

/** The step each lane plays, and how many times it has looped, at playhead
 *  `position` (cycles); null before it plays. */
export function playingSteps(
    tab: GridTab,
    position: number | null,
): ({ step: number; loop: number } | null)[] {
    return tab.voices.map((voice, lane) => {
        if (position === null || !voice || voice.length === 0) {
            return null;
        }
        const slot = Math.floor(position * laneSpeed(tab, lane) + 1e-9);
        return {
            loop: Math.floor(slot / voice.length),
            step: ((slot % voice.length) + voice.length) % voice.length,
        };
    });
}

/** The steps lane `lane` plays to a cycle. */
export function laneSpeed(tab: GridTab, lane: number): number {
    return tab.laneSpeeds?.[lane] ?? tab.stepsPerCycle;
}

/** The struct step playing at playhead `position` (cycles); null before
 *  it plays or with no struct. */
export function playingStruct(
    tab: GridTab,
    position: number | null,
): { step: number; loop: number } | null {
    const struct = tab.struct;
    if (position === null || !struct) {
        return null;
    }
    const length =
        struct.steps.length === 0 ? struct.stepsPerCycle : struct.steps.length;
    const slot = Math.floor(position * struct.stepsPerCycle + 1e-9);
    return {
        loop: Math.floor(slot / length),
        step: ((slot % length) + length) % length,
    };
}

/** The step of `step` a loop plays: a `<…>` step's entry for `loop`. */
export function stepInLoop(step: GridStep, loop: number): GridStep {
    return step.kind === 'loop' && step.loops.length > 0
        ? step.loops[loop % step.loops.length]
        : step;
}

/** Whether `step` sounds a note at its start. */
export function isOnset(step: GridStep): boolean {
    return step.kind === 'played' || step.kind === 'other';
}

/** What the grid writes into a `$grid`'s call: its steps string, the scale
 *  its steps are degrees of, and the struct that samples them, null for
 *  none. */
export interface GridWrite {
    steps: string;
    scale: string | null;
    struct: string | null;
}
