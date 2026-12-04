import { describe, expect, it } from 'vitest';

import {
    type KeyframeLiteral,
    type KeyframesSourceOp,
    computeKeyframesSourceEdit,
    keyframeLiteralSpans,
} from '../keyframesSourceEdit';
import { CODE_STYLE } from './codeStyle';
import { panelEdited, rewritten } from './panelEdits';

/** The edit `op` makes to the `$keyframes` call in `source`, which holds
 *  `count` keyframes. */
function editOf(source: string, count: number, op: KeyframesSourceOp) {
    return computeKeyframesSourceEdit(
        source,
        source.indexOf('$keyframes'),
        count,
        op,
        CODE_STYLE,
    );
}

function run(source: string, count: number, op: KeyframesSourceOp): string {
    return panelEdited(source, editOf(source, count, op));
}

/** Write `text` over the literal that holds keyframe `index`'s value. */
function writeValue(
    source: string,
    count: number,
    index: number,
    lane: number,
    text: string,
): string {
    const literal: KeyframeLiteral = {
        key: 'value',
        op: { index, kind: 'value', lane },
        part: 0,
        parts: 1,
    };
    const anchor = source.indexOf('$keyframes');
    const spans = keyframeLiteralSpans(source, anchor, count, [literal]);
    return rewritten(source, spans, () => text);
}

describe('keyframe values', () => {
    it('rewrites a bare value and a tuple value in place', () => {
        const src = `$keyframes([0, ['c3', 0.5], 2], { ui: true })`;
        expect(writeValue(src, 3, 0, 0, '1.5')).toBe(
            `$keyframes([1.5, ['c3', 0.5], 2], { ui: true })`,
        );
        expect(writeValue(src, 3, 1, 0, '-2')).toBe(
            `$keyframes([0, [-2, 0.5], 2], { ui: true })`,
        );
    });

    it('edits one lane of a per-lane value and keeps a shared one shared', () => {
        const src = `$keyframes([[[0, 3], 0], [1, 1]])`;
        expect(writeValue(src, 2, 0, 1, '4')).toBe(
            `$keyframes([[[0, 4], 0], [1, 1]])`,
        );
        expect(writeValue(src, 2, 1, 1, '2')).toBe(
            `$keyframes([[[0, 3], 0], [2, 1]])`,
        );
    });

    it('skips a value that is not a literal', () => {
        const src = `$keyframes([lfo, 1])`;
        expect(writeValue(src, 2, 0, 0, '1')).toBe(src);
        expect(editOf(src, 2, { index: 0, kind: 'value', lane: 0 })).toEqual({
            ok: false,
            reason: 'skipped',
        });
    });

    it('keeps the parentheses around a value', () => {
        expect(writeValue(`$keyframes([(0), 1])`, 2, 0, 0, '3')).toBe(
            `$keyframes([(3), 1])`,
        );
    });

    it('writes nothing into a list whose length changed by hand', () => {
        const src = `$keyframes([0, 1, 2])`;
        expect(writeValue(src, 2, 0, 0, '3')).toBe(src);
    });
});

describe('positions', () => {
    it('adds a time to a bare value and keeps its curve', () => {
        expect(
            run(`$keyframes([0, 3, 4])`, 3, {
                index: 1,
                kind: 'position',
                position: '0.25',
            }),
        ).toBe(`$keyframes([0, [3, 0.25], 4])`);
        expect(
            run(`$keyframes([0, [3, null, 2], 4])`, 3, {
                index: 1,
                kind: 'position',
                position: '0.25',
            }),
        ).toBe(`$keyframes([0, [3, 0.25, 2], 4])`);
    });

    it('rewrites an existing time', () => {
        expect(
            run(`$keyframes([[0, 0], [3, 0.5]])`, 2, {
                index: 1,
                kind: 'position',
                position: '0.75',
            }),
        ).toBe(`$keyframes([[0, 0], [3, 0.75]])`);
    });
});

describe('curves', () => {
    it('sets a curve on each form', () => {
        const op = (...numbers: string[]): KeyframesSourceOp => ({
            index: 0,
            kind: 'curve',
            numbers,
        });
        const bend = op('2.5');
        expect(run(`$keyframes([0, 3])`, 2, bend)).toBe(
            `$keyframes([[0, null, 2.5], 3])`,
        );
        expect(run(`$keyframes([[0, undefined, 1], 3])`, 2, bend)).toBe(
            `$keyframes([[0, undefined, 2.5], 3])`,
        );
        expect(run(`$keyframes([[0, 0.2], 3])`, 2, op('1', '4.5'))).toBe(
            `$keyframes([[0, 0.2, [1, 4.5]], 3])`,
        );
        expect(
            run(
                `$keyframes([[0, null, [1, 2]], 3])`,
                2,
                op('1', '-2', '4', '5'),
            ),
        ).toBe(`$keyframes([[0, null, [1, -2, 4, 5]], 3])`);
        expect(run(`$keyframes([[0, 0.2, [1, 2]], 3])`, 2, bend)).toBe(
            `$keyframes([[0, 0.2, 2.5], 3])`,
        );
    });

    it('leaves a curve a cable drives', () => {
        expect(
            editOf(`$keyframes([[0, null, lfo], 3])`, 2, {
                index: 0,
                kind: 'curve',
                numbers: ['1'],
            }),
        ).toEqual({ ok: false, reason: 'skipped' });
    });

    it('collapses to the shortest form when cleared', () => {
        const clear: KeyframesSourceOp = {
            index: 0,
            kind: 'curve',
            numbers: null,
        };
        expect(run(`$keyframes([[0, null, 2], 3])`, 2, clear)).toBe(
            `$keyframes([0, 3])`,
        );
        expect(run(`$keyframes([[0, 0.5, [1, 2]], 3])`, 2, clear)).toBe(
            `$keyframes([[0, 0.5], 3])`,
        );
        expect(run(`$keyframes([[[0, 1], null, 2], 3])`, 2, clear)).toBe(
            `$keyframes([[[0, 1]], 3])`,
        );
        // An expression may hold an array, so it stays wrapped.
        expect(run(`$keyframes([[lanes, null, 2], 3])`, 2, clear)).toBe(
            `$keyframes([[lanes], 3])`,
        );
        expect(run(`$keyframes([['c3', null, 2], 3])`, 2, clear)).toBe(
            `$keyframes(['c3', 3])`,
        );
    });

    it('keeps a curve when the position moves', () => {
        expect(
            run(`$keyframes([[0, null, -2], 3])`, 2, {
                index: 0,
                kind: 'position',
                position: '0.25',
            }),
        ).toBe(`$keyframes([[0, 0.25, -2], 3])`);
    });
});

describe('wrap', () => {
    it('writes wrap, adding it or the config when absent', () => {
        const off: KeyframesSourceOp = { kind: 'wrap', wrap: false };
        expect(run(`$keyframes([0, 1])`, 2, off)).toBe(
            `$keyframes([0, 1], { wrap: false })`,
        );
        expect(run(`$keyframes([0, 1], { ui: true })`, 2, off)).toBe(
            `$keyframes([0, 1], { ui: true, wrap: false })`,
        );
        expect(
            run(`$keyframes([0, 1], { wrap: false })`, 2, {
                kind: 'wrap',
                wrap: true,
            }),
        ).toBe(`$keyframes([0, 1], { wrap: true })`);
    });

    it('refuses a config that is not an object literal', () => {
        expect(
            editOf(`$keyframes([0, 1], opts)`, 2, { kind: 'wrap', wrap: false })
                .ok,
        ).toBe(false);
    });
});

describe('rewrite', () => {
    it('keeps entries as written and gives untimed ones their position', () => {
        expect(
            run(`$keyframes([0, ['c3', 0.5, 2], 4])`, 3, {
                entries: [
                    { keep: 0, position: '0' },
                    { text: '[3, 0.25]' },
                    { keep: 1, position: '0.5' },
                    { keep: 2, position: '1' },
                ],
                kind: 'rewrite',
            }),
        ).toBe(`$keyframes([[0, 0], [3, 0.25], ['c3', 0.5, 2], [4, 1]])`);
    });

    it('writes a list that spans lines one entry per line', () => {
        const src = `$keyframes([
    0,
    4,
])`;
        expect(
            run(src, 2, {
                entries: [{ text: '[1, 0]' }, { text: '[2, 1]' }],
                kind: 'rewrite',
            }),
        ).toBe(`$keyframes([
    [1, 0],
    [2, 1],
])`);
    });
});

describe('adding and removing', () => {
    it('inserts in order on one line and across lines', () => {
        expect(
            run(`$keyframes([0, 4])`, 2, {
                index: 1,
                kind: 'add',
                position: null,
                value: '2',
            }),
        ).toBe(`$keyframes([0, 2, 4])`);
        const multi = `$keyframes([\n    [0, 0],\n    [4, 1],\n])`;
        expect(
            run(multi, 2, {
                index: 1,
                kind: 'add',
                position: '0.5',
                value: '2',
            }),
        ).toBe(`$keyframes([\n    [0, 0],\n    [2, 0.5],\n    [4, 1],\n])`);
        expect(
            run(`$keyframes([0, 4])`, 2, {
                index: 2,
                kind: 'add',
                position: '1',
                value: '1',
            }),
        ).toBe(`$keyframes([0, 4, [1, 1]])`);
    });

    it('removes a keyframe with its separator', () => {
        expect(
            run(`$keyframes([0, 2, 4])`, 3, { index: 1, kind: 'remove' }),
        ).toBe(`$keyframes([0, 4])`);
    });

    it('splits a shared value into one per lane', () => {
        expect(
            run(`$keyframes([2, [[0, 1], 1]])`, 2, {
                index: 0,
                kind: 'split',
                lanes: 2,
            }),
        ).toBe(`$keyframes([[[2, 2]], [[0, 1], 1]])`);
        expect(
            run(`$keyframes([[2, 0.5], 1])`, 2, {
                index: 0,
                kind: 'split',
                lanes: 3,
            }),
        ).toBe(`$keyframes([[[2, 2, 2], 0.5], 1])`);
    });
});

describe('stale code', () => {
    it('refuses a list whose length changed by hand', () => {
        const src = `$keyframes([0, 1, 2])`;
        expect(
            computeKeyframesSourceEdit(
                src,
                0,
                2,
                { index: 0, kind: 'remove' },
                CODE_STYLE,
            ),
        ).toEqual({ ok: false, reason: 'stale' });
        expect(
            computeKeyframesSourceEdit(
                `$keyframes(frames)`,
                0,
                2,
                { index: 0, kind: 'remove' },
                CODE_STYLE,
            ),
        ).toEqual({ ok: false, reason: 'unsupported' });
    });
});

describe('parentheses, types and `?.`', () => {
    const position: KeyframesSourceOp = {
        index: 0,
        kind: 'position',
        position: '0.2',
    };

    it.each<[string, KeyframesSourceOp, string]>([
        [`[(0), (2)]`, { index: 0, kind: 'remove' }, `[(2)]`],
        [`[(0), (2)]`, { index: 1, kind: 'remove' }, `[(0)]`],
        [`[(0), (1 + x)]`, position, `[[(0), 0.2], (1 + x)]`],
        [`[(1 + x), 2]`, position, `[[(1 + x), 0.2], 2]`],
        [`[[(1 + x), (0.5)], 2]`, position, `[[(1 + x), 0.2], 2]`],
        [`[([0, (null), (1)]), 2]`, position, `[[0, 0.2, (1)], 2]`],
        [
            `[(0), (1)]`,
            { index: 1, kind: 'add', position: '0.5', value: '9' },
            `[(0), [9, 0.5], (1)]`,
        ],
        [
            `[(0), (1)]`,
            { index: 2, kind: 'add', position: '1', value: '9' },
            `[(0), (1), [9, 1]]`,
        ],
        [
            `[(0) /* , */, (1)]`,
            { index: 0, kind: 'add', position: null, value: '9' },
            `[9, (0) /* , */, (1)]`,
        ],
        [
            `[(0), 1]`,
            { index: 0, kind: 'split', lanes: 2 },
            `[[[(0), (0)]], 1]`,
        ],
        [
            `[(0), (1)]`,
            {
                entries: [
                    { keep: 0, position: '0' },
                    { keep: 1, position: '1' },
                ],
                kind: 'rewrite',
            },
            `[[(0), 0], [(1), 1]]`,
        ],
    ])('%s', (list, op, expected) => {
        expect(run(`$keyframes(${list})`, 2, op)).toBe(
            `$keyframes(${expected})`,
        );
    });

    it('writes wrap into a call behind `?.`', () => {
        expect(
            run(`$keyframes?.([(0), (1)])`, 2, { kind: 'wrap', wrap: false }),
        ).toBe(`$keyframes?.([(0), (1)], { wrap: false })`);
    });

    it.each([
        ['an unfinished call elsewhere', '', '\nfoo('],
        ['two declarations of one name', 'const a = 1\nconst a = 2\n', ''],
        ['an unfinished call around it', 'foo(', ''],
    ])('keeps types beside %s', (_, before, after) => {
        const patch = (call: string) => `${before}${call}${after}`;
        expect(
            run(patch(`$keyframes([[x as any, 0.5], 1])`), 2, position),
        ).toBe(patch(`$keyframes([[x as any, 0.2], 1])`));
        expect(
            run(patch(`$keyframes([0, 1], { clk: c as any, n: n! })`), 2, {
                kind: 'wrap',
                wrap: false,
            }),
        ).toBe(
            patch(`$keyframes([0, 1], { clk: c as any, n: n!, wrap: false })`),
        );
    });

    it('edits no call that does not parse', () => {
        expect(editOf(`$keyframes([[x as any 0.5], 1])`, 2, position)).toEqual({
            ok: false,
            reason: 'unsupported',
        });
        expect(editOf(`$keyframes([0, 1]`, 2, position).ok).toBe(false);
    });
});
