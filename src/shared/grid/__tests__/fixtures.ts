import type { GridStep, GridTab } from '../model';
import { DEFAULT_KEY, type GridKey } from '../scales';

export const played = (notes: string, velocity = 5): GridStep => ({
    kind: 'played',
    notes: notes.split(','),
    velocity,
});

export const rest: GridStep = { kind: 'rest' };
export const tie: GridStep = { kind: 'tie' };

export const C_MINOR: GridKey = {
    intervals: [0, 2, 3, 5, 7, 8, 10],
    octave: null,
    root: 0,
    scale: 'minor',
};

export function noteTab(
    steps: GridStep[],
    changes: Partial<GridTab> = {},
): GridTab {
    return {
        flats: false,
        ghosts: [],
        id: '$grid-1',
        inKey: false,
        key: DEFAULT_KEY,
        lanes: 2,
        mode: 'note',
        stepsPerCycle: 8,
        voices: [steps],
        ...changes,
    };
}

export function kitTab(
    voices: (GridStep[] | null)[],
    changes: Partial<GridTab> = {},
): GridTab {
    return {
        flats: false,
        ghosts: [],
        id: '$grid-2',
        inKey: false,
        key: DEFAULT_KEY,
        lanes: 1,
        mode: 'kit',
        stepsPerCycle: 4,
        voices: [...voices, ...Array<null>(16 - voices.length).fill(null)],
        ...changes,
    };
}
