import { describe, expect, it } from 'vitest';

import { computeEqLaneEdit, type EqLaneOp } from '../eqLaneEdit';
import { CODE_STYLE } from './codeStyle';
import { EQ_PATCH, eqAnchor, panelEdited } from './panelEdits';

describe('computeEqLaneEdit', () => {
    const result = (source: string, listCount: number, op: EqLaneOp) =>
        computeEqLaneEdit(source, eqAnchor(source), listCount, op, CODE_STYLE);

    const lane = (source: string, listCount: number, op: EqLaneOp): string =>
        panelEdited(source, result(source, listCount, op));

    it('splits a one-line shared list into two copies inline', () => {
        expect(
            lane(`$eq(x, { sections: [{ freq: 0 }], ui: true })`, 0, {
                kind: 'split',
            }),
        ).toBe(
            `$eq(x, { sections: [[{ freq: 0 }], [{ freq: 0 }]], ui: true })`,
        );
    });

    it('splits a multi-line shared list one copy per line', () => {
        expect(lane(EQ_PATCH, 0, { kind: 'split' })).toContain(
            `    sections: [
        [
            { type: 'lowShelf', freq: "150hz", gain: 3 },
            { freq: '1000hz', gain: -6, q: 2 }, // mids
        ],
        [
            { type: 'lowShelf', freq: "150hz", gain: 3 },
            { freq: '1000hz', gain: -6, q: 2 }, // mids
        ],
    ],`,
        );
    });

    it('splits without a trailing comma when the code style has none', () => {
        const list = '[\n    { freq: 0 }\n]';
        const source = `$eq(x, { sections: ${list} })`;
        const copy = '    [\n        { freq: 0 }\n    ]';
        expect(
            computeEqLaneEdit(
                source,
                0,
                0,
                { kind: 'split' },
                {
                    ...CODE_STYLE,
                    trailingComma: false,
                },
            ),
        ).toMatchObject({ edit: { text: `[\n${copy},\n${copy}\n]` } });
    });

    it('splits a config without sections into two empty lists', () => {
        expect(lane(`$eq(x, { ui: true })`, 0, { kind: 'split' })).toBe(
            `$eq(x, { ui: true, sections: [[], []] })`,
        );
    });

    it('adds a copy of a lane list', () => {
        expect(
            lane(
                `$eq(x, { sections: [[{ freq: 0 }], [{ freq: 1 }]], ui: true })`,
                2,
                { from: 1, kind: 'addLane' },
            ),
        ).toBe(
            `$eq(x, { sections: [[{ freq: 0 }], [{ freq: 1 }], [{ freq: 1 }]], ui: true })`,
        );
    });

    it('removes a lane list, collapsing the last two to the shared form', () => {
        const three = `$eq(x, { sections: [[{ freq: 0 }], [{ freq: 1 }], [{ freq: 2 }]], ui: true })`;
        expect(lane(three, 3, { index: 1, kind: 'removeLane' })).toBe(
            `$eq(x, { sections: [[{ freq: 0 }], [{ freq: 2 }]], ui: true })`,
        );
        const two = `$eq(x, {
    sections: [
        [
            { freq: 0 },
            { freq: 1 },
        ],
        [{ freq: 2 }],
    ],
    ui: true,
})`;
        expect(lane(two, 2, { index: 1, kind: 'removeLane' })).toBe(
            `$eq(x, {
    sections: [
        { freq: 0 },
        { freq: 1 },
    ],
    ui: true,
})`,
        );
    });

    it('reports a mismatched form or lane count as stale', () => {
        const per = `$eq(x, { sections: [[{ freq: 0 }], [{ freq: 1 }]], ui: true })`;
        expect(result(per, 0, { kind: 'split' })).toEqual({
            ok: false,
            reason: 'stale',
        });
        expect(result(per, 3, { index: 0, kind: 'removeLane' })).toEqual({
            ok: false,
            reason: 'stale',
        });
    });

    it('cannot copy a lane that is not a list', () => {
        expect(
            result(`$eq(x, { sections: [[a], lane] })`, 2, {
                from: 1,
                kind: 'addLane',
            }),
        ).toEqual({ ok: false, reason: 'unsupported' });
    });

    it('keeps the second of two lanes when the first is removed', () => {
        expect(
            lane(`$eq(x, { sections: [[a], [b]] })`, 2, {
                index: 0,
                kind: 'removeLane',
            }),
        ).toBe(`$eq(x, { sections: [b] })`);
    });

    it('keeps parentheses and types around lane lists', () => {
        expect(
            lane(`$eq(x, { sections: ([(a)]) })`, 0, { kind: 'split' }),
        ).toBe(`$eq(x, { sections: ([[(a)], [(a)]]) })`);
        expect(
            lane(`$eq(x, { sections: [([a]), ([b])] })`, 2, {
                from: 0,
                kind: 'addLane',
            }),
        ).toBe(`$eq(x, { sections: [([a]), ([b]), [a]] })`);
        const three = `$eq(x, { sections: [([a]), ([b]), ([c])] })`;
        expect(lane(three, 3, { index: 2, kind: 'removeLane' })).toBe(
            `$eq(x, { sections: [([a]), ([b])] })`,
        );
        expect(
            lane(`foo(\n$eq(x, { color: c as any })`, 0, { kind: 'split' }),
        ).toBe(`foo(\n$eq(x, { color: c as any, sections: [[], []] })`);
    });
});
