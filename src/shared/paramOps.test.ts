import { describe, expect, it } from 'vitest';
import { applyParamOps, editedValue, paramOps, setValue } from './paramOps';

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

    it('edits a list holding cables item by item, dropping items from the end', () => {
        const lfo = [cable('lfo'), 1];
        expect(paramOps({ list: [lfo, 1, 2] }, { list: [lfo, 4] })).toEqual([
            { op: 'set', path: ['list', 1], value: 4 },
            { op: 'remove', path: ['list', 2] },
        ]);
    });

    it('inserts non-cabled items around surviving items and skips new cabled items', () => {
        const before = {
            keyframes: [
                [cable('lfo'), 0.25],
                [1, 0.75],
            ],
        };
        const after = {
            keyframes: [
                [cable('lfo'), 0.25],
                [2, 0.4],
                [3, 0.5],
                [cable('env'), 0.6],
                [1, 0.75],
            ],
        };
        const ops = paramOps(before, after);
        expect(ops).toEqual([
            { op: 'insert', path: ['keyframes', 1], value: [2, 0.4] },
            { op: 'insert', path: ['keyframes', 2], value: [3, 0.5] },
        ]);
        expect(applyParamOps(before, ops)).toEqual({
            keyframes: [
                [cable('lfo'), 0.25],
                [2, 0.4],
                [3, 0.5],
                [1, 0.75],
            ],
        });
    });

    it('preserves a cabled item when multiple items are inserted or removed before it', () => {
        const before = {
            keyframes: [
                [0, 0],
                [cable('lfo'), 0.75],
            ],
        };
        const afterInsert = {
            keyframes: [
                [0, 0],
                [2, 0.2],
                [3, 0.4],
                [cable('lfo'), 0.8],
            ],
        };
        const insertOps = paramOps(before, afterInsert);
        expect(applyParamOps(before, insertOps)).toEqual(afterInsert);

        const removeOps = paramOps(afterInsert, before);
        expect(applyParamOps(afterInsert, removeOps)).toEqual(before);
    });

    it('removes a key the params dropped and sets one they gained', () => {
        expect(paramOps({ a: 1, b: 2 }, { a: 1, c: 3 })).toEqual([
            { op: 'set', path: ['c'], value: 3 },
            { op: 'remove', path: ['b'] },
        ]);
    });

    it('leaves out any change that would add or retarget a cable', () => {
        expect(paramOps({ input: cable('a') }, { input: cable('b') })).toEqual(
            [],
        );
        expect(
            paramOps({ input: { freq: 1 } }, { input: cable('lfo') }),
        ).toEqual([]);
        expect(
            paramOps({ list: [1] }, { list: [1, { freq: cable('lfo') }] }),
        ).toEqual([]);
        expect(paramOps({ a: 1 }, { a: 1, input: cable('lfo') })).toEqual([]);
    });

    it('sends nothing when a list holding cables switches between a flat list and a list of lists', () => {
        const modulated = { freq: cable('lfo'), gain: 3 };
        expect(
            paramOps(
                { sections: [[modulated], [{ freq: 500, gain: 1 }]] },
                { sections: [modulated] },
            ),
        ).toEqual([]);
        expect(
            paramOps(
                { sections: [modulated] },
                { sections: [[modulated], [{ freq: 500, gain: 1 }]] },
            ),
        ).toEqual([]);
    });
});

describe('applyParamOps', () => {
    it('applies each op that has a place in the params', () => {
        const params = { a: 1, list: [1, 2] };
        expect(
            applyParamOps(params, [
                { op: 'set', path: ['a'], value: 2 },
                { op: 'insert', path: ['list', 0], value: 0 },
                { op: 'remove', path: ['list', 2] },
                { op: 'set', path: ['list', 5], value: 9 },
                { op: 'set', path: ['missing', 'x'], value: 9 },
            ]),
        ).toEqual({ a: 2, list: [0, 1] });
        expect(params).toEqual({ a: 1, list: [1, 2] });
    });

    it('clones inserted and set values so later mutations do not alias them', () => {
        const added = { gain: 0 };
        const replaced = [{ gain: 1 }];
        const afterInsert = applyParamOps({ list: [] }, [
            { op: 'insert', path: ['list', 0], value: added },
        ]) as { list: { gain: number }[] };
        added.gain = 6;
        expect(afterInsert.list[0].gain).toBe(0);

        const afterSet = applyParamOps({ list: [] }, [
            { op: 'set', path: ['list'], value: replaced },
        ]) as { list: { gain: number }[] };
        replaced[0].gain = 9;
        expect(afterSet.list[0].gain).toBe(1);
    });

    it('skips negative array indices and ops that step into a cable', () => {
        const params = { input: cable('osc'), list: [1, 2] };
        expect(
            applyParamOps(params, [
                { op: 'set', path: ['list', -1], value: 9 },
                { op: 'remove', path: ['list', -1] },
                { op: 'set', path: ['input', 'port'], value: 'lp' },
                { op: 'remove', path: ['input', 'port'] },
            ]),
        ).toEqual(params);
    });
});
