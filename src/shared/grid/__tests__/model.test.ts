import { describe, expect, test } from 'vitest';

import {
    isOnset,
    playingSteps,
    stepInLoop,
    type GridStep,
    type GridTab,
} from '../model';
import { DEFAULT_KEY } from '../scales';

const played = (note: string): GridStep => ({
    kind: 'played',
    notes: [note],
    velocity: 5,
});
const rest: GridStep = { kind: 'rest' };

function tab(voices: (GridStep[] | null)[], stepsPerCycle = 4): GridTab {
    return {
        flats: false,
        ghosts: [],
        id: '$grid-1',
        inKey: false,
        key: DEFAULT_KEY,
        lanes: 1,
        mode: 'kit',
        stepsPerCycle,
        voices,
    };
}

describe('playingSteps', () => {
    test('is null before the playhead starts and for an empty lane', () => {
        const t = tab([[rest], null, []]);
        expect(playingSteps(t, null)).toEqual([null, null, null]);
        expect(playingSteps(t, 0)).toEqual([{ loop: 0, step: 0 }, null, null]);
    });

    test('a kit lane steps at its own speed', () => {
        const t = {
            ...tab([
                [rest, rest, rest, rest],
                [rest, rest, rest],
            ]),
            laneSpeeds: [4, 3],
        };
        expect(playingSteps(t, 0.5)).toEqual([
            { loop: 0, step: 2 },
            { loop: 0, step: 1 },
        ]);
        expect(playingSteps(t, 1.4)).toEqual([
            { loop: 1, step: 1 },
            { loop: 1, step: 1 },
        ]);
    });

    test('each lane loops at its own length, counting its loops', () => {
        const t = tab([
            [rest, rest, rest, rest],
            [rest, rest, rest],
        ]);
        expect(playingSteps(t, 0.5)).toEqual([
            { loop: 0, step: 2 },
            { loop: 0, step: 2 },
        ]);
        expect(playingSteps(t, 1.75)).toEqual([
            { loop: 1, step: 3 },
            { loop: 2, step: 1 },
        ]);
    });

    test('a position on a step boundary plays that step', () => {
        const t = tab([[rest, rest, rest]], 3);
        expect(playingSteps(t, 1 / 3)).toEqual([{ loop: 0, step: 1 }]);
        expect(playingSteps(t, 2 / 3)).toEqual([{ loop: 0, step: 2 }]);
    });
});

describe('stepInLoop', () => {
    test('a <…> step plays its entries in turn', () => {
        const loop: GridStep = {
            kind: 'loop',
            loops: [played('c3'), rest, played('e3')],
        };
        expect(stepInLoop(loop, 0)).toEqual(played('c3'));
        expect(stepInLoop(loop, 1)).toEqual(rest);
        expect(stepInLoop(loop, 5)).toEqual(played('e3'));
    });

    test('any other step plays itself', () => {
        expect(stepInLoop(played('c3'), 3)).toEqual(played('c3'));
        const empty: GridStep = { kind: 'loop', loops: [] };
        expect(stepInLoop(empty, 1)).toBe(empty);
    });
});

describe('isOnset', () => {
    test('a played step or one the grid doesn’t take apart sounds', () => {
        expect(isOnset(played('c3'))).toBe(true);
        expect(isOnset({ kind: 'other' })).toBe(true);
        expect(isOnset(rest)).toBe(false);
        expect(isOnset({ kind: 'tie' })).toBe(false);
        expect(isOnset({ kind: 'loop', loops: [played('c3')] })).toBe(false);
    });
});
