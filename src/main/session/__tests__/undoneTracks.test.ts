import { describe, expect, it } from 'vitest';
import {
    ANN_UNDOES,
    begin,
    BEN_UNDOES,
    type Edit,
    endEach,
    makeAll,
    sim,
} from './undoneSteps';

const linesOf = (...lines: readonly string[]) =>
    lines.map((line) => `${line}\n`).join('');

const TRACKS = [
    "a: $saw('c2')",
    "b: $sine('e4')",
    "c: $pulse('g3')",
    'd: $noise()',
] as const;
const [A, B, C, D] = TRACKS;
const PATCH = linesOf(...TRACKS);

/** Deletes some code of the text at once. */
const deleted = (code: string): Edit => ['ben', `|${code}|`, ''];

endEach();

describe('deleting tracks and undoing that gives back whose they are', () => {
    const CHANGED = A.replace('c2', 'd2');

    it.each([
        ['one that someone moved and changed', linesOf(CHANGED)],
        ['that and one that it went past', linesOf(C, CHANGED)],
        ['that and the ones below', linesOf(C, CHANGED, D)],
        ['every track', linesOf(B, C, CHANGED, D)],
    ])('%s', async (_, code) => {
        await begin(PATCH);
        makeAll([['ann', `|${linesOf(A)}|`, '']], false);
        makeAll([['ann', `||${D}`, linesOf(CHANGED)]], false);
        const text = sim.docText();
        const held = sim.claimOwners();
        expect(Object.values(held)).toContain('ann');
        makeAll([deleted(code), BEN_UNDOES], false);
        expect(sim.docText()).toBe(text);
        expect(sim.claimOwners()).toEqual(held);
        expect((await sim.run('ben')).source).toBe(PATCH);
        expect((await sim.run('ann')).source).toBe(text);
    });

    it.each([
        ['one that someone changed', 1],
        ['that and the next', 2],
        ['that and the next two', 3],
        ['every track', 4],
    ])('%s, and whoever changed it can undo that', async (_, count) => {
        await begin(PATCH);
        makeAll([['ann', "'|c|2'", 'd']], false);
        const text = sim.docText();
        const held = sim.claimOwners();
        expect(Object.values(held)).toEqual(['ann']);
        const code = linesOf(...text.split('\n').slice(0, count));
        makeAll([deleted(code), BEN_UNDOES], false);
        expect(sim.docText()).toBe(text);
        expect(sim.claimOwners()).toEqual(held);
        makeAll([ANN_UNDOES], false);
        expect(sim.docText()).toBe(PATCH);
        expect(sim.claimOwners()).toEqual({});
    });
});
