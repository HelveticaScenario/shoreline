import { describe, expect, it } from 'vitest';
import { editedValue, paramOps, setValue } from './paramOps';

const cable = (module: string) => ({
    lane: 0,
    module,
    port: 'output',
    type: 'cable',
});

describe('editedValue', () => {
    it('reads the value a control edit sets', () => {
        expect(editedValue(setValue(0.7))).toBe(0.7);
    });

    it('is undefined for an edit that sets no control value', () => {
        expect(
            editedValue([{ op: 'set', path: ['gain'], value: 0.7 }]),
        ).toBeUndefined();
        expect(
            editedValue([{ op: 'set', path: ['value', 0], value: 0.7 }]),
        ).toBeUndefined();
    });
});

describe('paramOps', () => {
    it('sets only the values that changed', () => {
        const before = {
            input: cable('osc'),
            sections: [
                [
                    { freq: cable('lfo'), gain: 0 },
                    { freq: 2, gain: 0 },
                ],
            ],
        };
        const after = {
            input: cable('osc'),
            sections: [
                [
                    { freq: cable('lfo'), gain: 0.5 },
                    { freq: 2, gain: 0 },
                ],
            ],
        };
        expect(paramOps(before, after)).toEqual([
            { op: 'set', path: ['sections', 0, 0, 'gain'], value: 0.5 },
        ]);
    });

    it('inserts or removes the one item a list gained or lost', () => {
        const a = { freq: 1 };
        const b = { freq: 2 };
        const c = { freq: 3 };
        expect(paramOps({ list: [a, c] }, { list: [a, b, c] })).toEqual([
            { op: 'insert', path: ['list', 1], value: b },
        ]);
        expect(paramOps({ list: [a, b, c] }, { list: [a, c] })).toEqual([
            { op: 'remove', path: ['list', 1] },
        ]);
        expect(paramOps({ list: [a] }, { list: [a, b] })).toEqual([
            { op: 'insert', path: ['list', 1], value: b },
        ]);
    });

    it('sets a list whole that changed by more than one item', () => {
        expect(paramOps({ list: [1] }, { list: [2, 3, 4] })).toEqual([
            { op: 'set', path: ['list'], value: [2, 3, 4] },
        ]);
    });

    it('removes a key the params dropped and sets one they gained', () => {
        expect(paramOps({ a: 1, b: 2 }, { a: 1, c: 3 })).toEqual([
            { op: 'set', path: ['c'], value: 3 },
            { op: 'remove', path: ['b'] },
        ]);
    });

    it('never carries a cable', () => {
        expect(paramOps({ input: cable('a') }, { input: cable('b') })).toEqual(
            [],
        );
        expect(
            paramOps({ list: [1] }, { list: [1, { freq: cable('lfo') }] }),
        ).toEqual([]);
    });
});
