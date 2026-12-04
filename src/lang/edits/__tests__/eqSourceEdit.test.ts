import { describe, expect, it } from 'vitest';

import {
    computeEqSourceEdit,
    type EqField,
    eqLiteralSpans,
    type EqSourceOp,
} from '../eqSourceEdit';
import type { EqListTarget } from '../eqSourceLocate';
import type { FieldLiteral, SourceEditResult } from '../panelEdit';
import { CODE_STYLE } from './codeStyle';
import { EQ_PATCH, eqAnchor, panelEdited, rewritten } from './panelEdits';

const str = (text: string) => (q: string) => `${q}${text}${q}`;
const num = (text: string) => () => text;

const shared = (count: number) => ({ count, list: null, listCount: 1 });

function result(
    source: string,
    target: EqListTarget,
    op: EqSourceOp,
): SourceEditResult {
    const anchor = eqAnchor(source);
    return computeEqSourceEdit(source, anchor, target, op, CODE_STYLE);
}

function run(
    source: string,
    count: number | EqListTarget,
    op: EqSourceOp,
): string {
    const target = typeof count === 'number' ? shared(count) : count;
    return panelEdited(source, result(source, target, op));
}

/** The op that writes a field its section does not hold. */
const insert = (field: EqField, text: FieldLiteral, index = 0): EqSourceOp => ({
    field,
    index,
    kind: 'set',
    text,
});

/** `source` with `text` over the literals of section `index`'s field. */
function write(
    source: string,
    count: number | EqListTarget,
    field: EqField,
    text: FieldLiteral,
    index = 0,
): string {
    const target = typeof count === 'number' ? shared(count) : count;
    const spans = eqLiteralSpans(source, eqAnchor(source), [
        { field, index, key: field, target },
    ]);
    return rewritten(source, spans, text);
}

describe('computeEqSourceEdit set', () => {
    it('rewrites a string literal in its own quotes', () => {
        expect(write(EQ_PATCH, 2, 'freq', str('180hz'))).toContain(
            `{ type: 'lowShelf', freq: "180hz", gain: 3 }`,
        );
        expect(write(EQ_PATCH, 2, 'type', str('peak'))).toContain(
            `{ type: 'peak', freq: "150hz", gain: 3 }`,
        );
    });

    it('rewrites negative numbers', () => {
        expect(write(EQ_PATCH, 2, 'gain', num('-2'), 1)).toContain(
            `{ freq: '1000hz', gain: -2, q: 2 }, // mids`,
        );
    });

    it('inserts absent properties', () => {
        expect(run(EQ_PATCH, 2, insert('q', num('0.5')))).toContain(
            `{ type: 'lowShelf', freq: "150hz", gain: 3, q: 0.5 }`,
        );
        expect(run(EQ_PATCH, 2, insert('type', str('peak'), 1))).toContain(
            `{ freq: '1000hz', gain: -6, q: 2, type: 'peak' }`,
        );
    });

    it('leaves a value that is not a literal, and still adds others', () => {
        const src = `$eq(x, { sections: [{ freq: lfo, gain: g }], ui: true })`;
        expect(write(src, 1, 'freq', str('100hz'))).toBe(src);
        expect(result(src, shared(1), insert('freq', str('100hz')))).toEqual({
            ok: false,
            reason: 'skipped',
        });
        expect(run(src, 1, insert('q', num('3')))).toBe(
            `$eq(x, { sections: [{ freq: lfo, gain: g, q: 3 }], ui: true })`,
        );
    });

    it('reports a hand-changed section count as stale', () => {
        expect(write(EQ_PATCH, 3, 'gain', num('1'))).toBe(EQ_PATCH);
        expect(result(EQ_PATCH, shared(3), insert('q', num('1')))).toEqual({
            ok: false,
            reason: 'stale',
        });
    });

    it('reports a moved anchor as stale', () => {
        const res = computeEqSourceEdit(
            EQ_PATCH,
            eqAnchor(EQ_PATCH) + 1,
            shared(2),
            insert('q', num('1')),
            CODE_STYLE,
        );
        expect(res).toEqual({ ok: false, reason: 'stale' });
    });

    it('reports a non-literal sections value as unsupported', () => {
        const source = `$eq(x, { sections: bands, ui: true })`;
        expect(result(source, shared(1), insert('gain', num('1')))).toEqual({
            ok: false,
            reason: 'unsupported',
        });
    });

    it('ignores other eq calls and strings spelling eq(', () => {
        const before = `a.eq(1); const s = 'eq('; `;
        expect(
            write(
                `${before}$eq(x, { sections: [{ freq: 0 }], ui: true })`,
                1,
                'freq',
                num('1'),
            ),
        ).toBe(`${before}$eq(x, { sections: [{ freq: 1 }], ui: true })`);
    });
});

describe('computeEqSourceEdit per-lane lists', () => {
    const perLane = `$eq(x, {
    sections: [
        [{ freq: 0 }],
        [{ freq: 1 }, { freq: 2 }],
    ],
    ui: true,
})`;

    it('edits only the addressed lane list', () => {
        const second = { count: 2, list: 1, listCount: 2 };
        expect(run(perLane, second, insert('gain', num('3'), 1))).toContain(
            `[{ freq: 1 }, { freq: 2, gain: 3 }],`,
        );
        expect(
            run(
                perLane,
                { count: 1, list: 0, listCount: 2 },
                { fields: { freq: num('5') }, kind: 'add' },
            ),
        ).toContain(`[{ freq: 0 }, { freq: 5 }],`);
        expect(write(perLane, second, 'freq', num('3'), 1)).toContain(
            `[{ freq: 1 }, { freq: 3 }],`,
        );
        expect(run(perLane, second, { index: 0, kind: 'remove' })).toContain(
            `[{ freq: 2 }],`,
        );
    });

    it('reports a changed form or lane count as stale', () => {
        const op = insert('gain', num('1'));
        expect(result(perLane, shared(2), op)).toEqual({
            ok: false,
            reason: 'stale',
        });
        expect(
            result(perLane, { count: 1, list: 0, listCount: 3 }, op),
        ).toEqual({ ok: false, reason: 'stale' });
    });

    it('reports a non-literal lane list as unsupported', () => {
        expect(
            result(
                `$eq(x, { sections: [[{ freq: 0 }], bands], ui: true })`,
                { count: 1, list: 1, listCount: 2 },
                insert('freq', num('1')),
            ),
        ).toEqual({ ok: false, reason: 'unsupported' });
    });
});

describe('computeEqSourceEdit call forms', () => {
    it('finds sections in the chain form', () => {
        const src = `$saw('c2').eq({ sections: [{ freq: 0 }], ui: true })`;
        expect(run(src, 1, insert('gain', num('2')))).toBe(
            `$saw('c2').eq({ sections: [{ freq: 0, gain: 2 }], ui: true })`,
        );
    });

    it('edits a config that leaves ui at its default', () => {
        expect(
            run(
                `$eq(x, { sections: [{ freq: 0 }] })`,
                1,
                insert('gain', num('1')),
            ),
        ).toBe(`$eq(x, { sections: [{ freq: 0, gain: 1 }] })`);
    });

    it('writes a config into a call without one', () => {
        const add = {
            fields: { freq: str('1000hz') },
            kind: 'add' as const,
        };
        expect(run(`$eq(x)`, 0, add)).toBe(
            `$eq(x, { sections: [{ freq: '1000hz' }] })`,
        );
        expect(run(`$saw('c2').eq()`, 0, add)).toBe(
            `$saw('c2').eq({ sections: [{ freq: '1000hz' }] })`,
        );
    });
});

describe('computeEqSourceEdit add/remove', () => {
    it('adds sections to a config without them', () => {
        expect(
            run(`$eq(x, { ui: true })`, 0, {
                fields: { freq: str('1000hz'), type: str('peak') },
                kind: 'add',
            }),
        ).toBe(
            `$eq(x, { ui: true, sections: [{ type: 'peak', freq: '1000hz' }] })`,
        );
        // Only an empty shared list can be missing.
        expect(
            result(`$eq(x, { ui: true })`, shared(1), {
                fields: { freq: num('1') },
                kind: 'add',
            }),
        ).toEqual({ ok: false, reason: 'stale' });
    });

    it('appends to an empty array', () => {
        expect(
            run(`$eq(x, { sections: [], ui: true })`, 0, {
                fields: { freq: num('1') },
                kind: 'add',
            }),
        ).toBe(`$eq(x, { sections: [{ freq: 1 }], ui: true })`);
    });

    it('appends to an expanded array on its own line', () => {
        const out = run(EQ_PATCH, 2, {
            fields: { freq: str('5000hz'), gain: num('2'), type: str('peak') },
            kind: 'add',
        });
        expect(out).toContain(
            `        { freq: '1000hz', gain: -6, q: 2 }, // mids
        { type: 'peak', freq: '5000hz', gain: 2 },
    ],`,
        );
    });

    it('appends to an expanded array without a trailing comma', () => {
        const src = `$eq(x, { ui: true, sections: [
  { freq: 0 }
] })`;
        expect(run(src, 1, { fields: { freq: num('1') }, kind: 'add' }))
            .toBe(`$eq(x, { ui: true, sections: [
  { freq: 0 },
  { freq: 1 }
] })`);
    });

    it('appends inline to a one-line array', () => {
        expect(
            run(`$eq(x, { sections: [{ freq: 0 }], ui: true })`, 1, {
                fields: { freq: num('1') },
                kind: 'add',
            }),
        ).toBe(`$eq(x, { sections: [{ freq: 0 }, { freq: 1 }], ui: true })`);
    });

    it('removes a first or middle element with its separator', () => {
        expect(run(EQ_PATCH, 2, { index: 0, kind: 'remove' })).toContain(
            `    sections: [
        { freq: '1000hz', gain: -6, q: 2 }, // mids
    ],`,
        );
        expect(
            run(
                `$eq(x, { sections: [{ freq: 0 }, { freq: 1 }, { freq: 2 }], ui: true })`,
                3,
                { index: 1, kind: 'remove' },
            ),
        ).toBe(`$eq(x, { sections: [{ freq: 0 }, { freq: 2 }], ui: true })`);
    });

    it('removes the last element and its comment, keeping a trailing comma', () => {
        expect(run(EQ_PATCH, 2, { index: 1, kind: 'remove' })).toContain(
            `    sections: [
        { type: 'lowShelf', freq: "150hz", gain: 3 },
    ],`,
        );
    });

    it('removing the only section leaves an empty list', () => {
        expect(
            run(`$eq(x, { sections: [{ freq: 0 }], ui: true })`, 1, {
                index: 0,
                kind: 'remove',
            }),
        ).toBe(`$eq(x, { sections: [], ui: true })`);
    });
});

describe('computeEqSourceEdit beside parentheses, types and `?.`', () => {
    const set = insert('gain', num('3'));
    const add: EqSourceOp = { fields: { freq: num('3') }, kind: 'add' };

    it.each<[string, number, EqSourceOp, string]>([
        [`[({ freq: 0 })]`, 1, set, `[({ freq: 0, gain: 3 })]`],
        [`[{ freq: (f) }]`, 1, set, `[{ freq: (f), gain: 3 }]`],
        [`[(a), (b)]`, 2, add, `[(a), (b), { freq: 3 }]`],
        [`[(a), (b),]`, 2, add, `[(a), (b), { freq: 3 }]`],
        [`[(a), (b)]`, 2, { index: 0, kind: 'remove' }, `[(b)]`],
        [`[(a), (b)]`, 2, { index: 1, kind: 'remove' }, `[(a)]`],
        [`[(a), (b), c]`, 3, { index: 1, kind: 'remove' }, `[(a), c]`],
        [`[(a)]`, 1, { index: 0, kind: 'remove' }, `[]`],
    ])('%s', (sections, count, op, expected) => {
        expect(run(`$eq((x), { sections: ${sections} })`, count, op)).toBe(
            `$eq((x), { sections: ${expected} })`,
        );
    });

    it.each([
        [
            `$eq((x), { sections: [{ gain: (0) }] })`,
            `$eq((x), { sections: [{ gain: (3) }] })`,
        ],
        [
            `$eq((x), { sections: ([{ gain: 0 }]) })`,
            `$eq((x), { sections: ([{ gain: 3 }]) })`,
        ],
        [
            `x?.eq({ sections: [{ gain: 1 }] })`,
            `x?.eq({ sections: [{ gain: 3 }] })`,
        ],
        [
            `(x.eq(({ sections: [{ gain: 1 }] }))).lpf()`,
            `(x.eq(({ sections: [{ gain: 3 }] }))).lpf()`,
        ],
        // The last of a repeated property is the one that plays.
        [
            `$eq(x, { sections: [{ gain: 1 }], sections: [{ gain: 1, gain: 2 }] })`,
            `$eq(x, { sections: [{ gain: 1 }], sections: [{ gain: 1, gain: 3 }] })`,
        ],
    ])('the gain in %s is rewritten', (source, expected) => {
        expect(write(source, 1, 'gain', num('3'))).toBe(expected);
    });

    it('writes a config into an optional call', () => {
        expect(run(`(x).eq?.()`, 0, add)).toBe(
            `(x).eq?.({ sections: [{ freq: 3 }] })`,
        );
    });

    it('cannot write sections that a getter gives', () => {
        expect(
            result(
                `$eq(x, { sections: [], get sections() { return [] } })`,
                shared(0),
                add,
            ),
        ).toEqual({ ok: false, reason: 'unsupported' });
    });

    it.each([
        ['an unfinished call elsewhere', '', '\nfoo('],
        ['two declarations of one name', 'const a = 1\nconst a = 2\n', ''],
        ['an unfinished call around it', 'foo(', ''],
    ])('keeps types beside %s', (_, before, after) => {
        const typed = `$eq($saw(), { sections: [{ freq: f as any, q: q! }] })`;
        expect(run(`${before}${typed}${after}`, 1, set)).toBe(
            `${before}$eq($saw(), { sections: [{ freq: f as any, q: q!, gain: 3 }] })${after}`,
        );
        expect(
            run(`${before}$eq(x, { color: c as any })${after}`, 0, add),
        ).toBe(
            `${before}$eq(x, { color: c as any, sections: [{ freq: 3 }] })${after}`,
        );
    });

    it('edits no call that does not parse', () => {
        for (const source of [
            `$eq(x, { sections: [{ freq: f as any gain: 1 }] })`,
            `$eq(x, { sections: [{ gain: 1 },, })`,
            `$eq(x, { sections: [{ gain: 1 }`,
        ]) {
            expect(write(source, 1, 'gain', num('3'))).toBe(source);
            expect(result(source, shared(1), insert('q', num('3'))).ok).toBe(
                false,
            );
        }
    });
});
