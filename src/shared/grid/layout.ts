/**
 * Where everything sits on the 16×8 grid Shoreline plays. The left half works
 * like a Push's pads: four rows of steps above four rows of pads. The right
 * half holds a few buttons, and, while one is held, screens over the whole
 * grid.
 */

export const GRID_COLS = 16;
export const GRID_ROWS = 8;

/** The steps: the left half's top four rows, eight to a row. */
const STEP_COLS = 8;
const STEP_ROWS = 4;
/** The most steps a sequence or kit lane loops over. */
export const MAX_STEPS = STEP_COLS * STEP_ROWS;

/** The pads: the left half's bottom four rows. */
const PAD_TOP = STEP_ROWS;
const PAD_ROWS = 4;
/** Kit mode: the 4×4 drum pads, at the bottom left. */
const KIT_COLS = 4;

/** A button, by what it does. */
export type GridButton =
    | 'octaveUp'
    | 'octaveDown'
    | 'shift'
    | 'scale'
    | 'struct'
    | 'speed'
    | 'live'
    | 'tabs';

/** Each button's key. Octave buttons sit beside the pads; the held buttons
 *  run up the bottom right corner. */
export const BUTTONS: Record<GridButton, readonly [number, number]> = {
    live: [15, 2],
    octaveDown: [8, 7],
    octaveUp: [8, 6],
    scale: [15, 6],
    shift: [15, 5],
    speed: [15, 3],
    struct: [15, 4],
    tabs: [15, 7],
};

/** The button at key (x, y), or null. */
export function buttonAt(x: number, y: number): GridButton | null {
    for (const [button, [bx, by]] of Object.entries(BUTTONS)) {
        if (bx === x && by === y) {
            return button as GridButton;
        }
    }
    return null;
}

/** The step at key (x, y), or null off the steps. */
export function stepAt(x: number, y: number): number | null {
    return x >= 0 && x < STEP_COLS && y >= 0 && y < STEP_ROWS
        ? y * STEP_COLS + x
        : null;
}

/** The key of step `step`. */
export function stepKey(step: number): [number, number] {
    return [step % STEP_COLS, Math.floor(step / STEP_COLS)];
}

/** Note mode: the column and row (0 at the bottom) of the pad at key
 *  (x, y), or null off the pads. */
export function notePadAt(
    x: number,
    y: number,
): { col: number; row: number } | null {
    return x >= 0 && x < STEP_COLS && y >= PAD_TOP && y < PAD_TOP + PAD_ROWS
        ? { col: x, row: PAD_TOP + PAD_ROWS - 1 - y }
        : null;
}

/** The note pads' keys, bottom row first. */
export function notePadKeys(): {
    x: number;
    y: number;
    col: number;
    row: number;
}[] {
    const keys = [];
    for (let row = 0; row < PAD_ROWS; row++) {
        for (let col = 0; col < STEP_COLS; col++) {
            keys.push({ col, row, x: col, y: PAD_TOP + PAD_ROWS - 1 - row });
        }
    }
    return keys;
}

/** Kit mode: the lane of the drum pad at key (x, y), the first lane at the
 *  bottom left, or null off the pads. */
export function kitPadAt(x: number, y: number): number | null {
    const pad = notePadAt(x, y);
    return pad && x < KIT_COLS ? pad.row * KIT_COLS + pad.col : null;
}

/** The key of lane `lane`'s drum pad. */
export function kitPadKey(lane: number): [number, number] {
    return [
        lane % KIT_COLS,
        PAD_TOP + PAD_ROWS - 1 - Math.floor(lane / KIT_COLS),
    ];
}

/** The most tabs the tab screen shows: every key but the tab button's. */
export const MAX_TABS = GRID_COLS * GRID_ROWS - 1;

/** The tab at key (x, y) on the tab screen, counted from the top left. */
export function tabAt(x: number, y: number): number | null {
    const tab = y * GRID_COLS + x;
    return tab < MAX_TABS ? tab : null;
}

/** The scale screen: the twelve roots as a piano keyboard over the top two
 *  rows, the white keys C to B on the second row and the black keys above
 *  them, none above C or F. */
const WHITE_KEYS = [0, 2, 4, 5, 7, 9, 11];
const BLACK_KEYS = [null, 1, 3, null, 6, 8, 10];

/** The key of root `root` (a pitch class) on the scale screen. */
export function rootKey(root: number): [number, number] {
    const white = WHITE_KEYS.indexOf(root);
    return white >= 0 ? [white, 1] : [BLACK_KEYS.indexOf(root), 0];
}

/** The scale screen: the octaves the root can take, lowest first, along the
 *  top row right of the keyboard. */
export const KEY_OCTAVES = [1, 2, 3, 4, 5, 6, 7, 8];

/** The key of octave `octave` on the scale screen. */
export function octaveKey(octave: number): [number, number] {
    return [octave + 7, 0];
}

/** The scale screen: In key and Chromatic, right of the keyboard. */
export const KEY_MODE_KEYS = {
    chromatic: [10, 1],
    inKey: [9, 1],
} as const;
/** The scale screen: the scales from the third row, sixteen to a row. */
export const SCALE_ROW = 2;

/** The speed screen: the steps per cycle it offers, from the left. */
export const SPEEDS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];

/** The speed screen: the row of the steps' speeds, and of the struct's. */
export const SPEED_ROWS = { steps: 0, struct: 1 } as const;
