/**
 * The rules every panel edit keeps: parentheses stay paired, `?.` chains are
 * read through, and text that does not parse is never rewritten by guesswork.
 */
import { describe, expect, test } from 'vitest';

import {
    computeSetMainGainEdit,
    computeTrackSendEdit,
    groupCollapseEdit,
    parseShoreline,
} from '@shoreline/lang';
import { BUSES, applied, edited } from './trackEdits';
import { CODE_STYLE } from './codeStyle';

const LAYOUT = { ...CODE_STYLE, tabWidth: 2 };

/** A track's value, and what `.track(...)` chains on once the mixer adds it. */
const RECEIVERS: [value: string, receiver: string][] = [
    ["$saw('c2')", "$saw('c2')"],
    ["($saw('c2'))", "($saw('c2'))"],
    ["(($saw('c2')))", "(($saw('c2')))"],
    ["($saw('c2') /* a */ )", "($saw('c2') /* a */ )"],
    ['voice', 'voice'],
    ['(voice)', '(voice)'],
    ['a + b', '(a + b)'],
    ['(a + b)', '(a + b)'],
    ['(a) + (b)', '((a) + (b))'],
    ['(a + b) * (c + d)', '((a + b) * (c + d))'],
    ["on ? $saw('c2') : $sine('c2')", "(on ? $saw('c2') : $sine('c2'))"],
    ["(on ? $saw('c2') : $sine('c2'))", "(on ? $saw('c2') : $sine('c2'))"],
    ['(on) ? a : (b)', '((on) ? a : (b))'],
    ["voice := $saw('c2')", "(voice := $saw('c2'))"],
    ["(voice := $saw('c2'))", "(voice := $saw('c2'))"],
    ["voice: Collection := $saw('c2')", "(voice: Collection := $saw('c2'))"],
    ['synth?.voice', 'synth?.voice'],
    ['(synth?.voice)', '(synth?.voice)'],
    ["$saw('c2')?.lpf(1)", "$saw('c2')?.lpf(1)"],
    ["$saw('c2').scope()", "$saw('c2').scope()"],
    ['f<number>(1)', 'f<number>(1)'],
    ['(f)<number>(1)', '(f)<number>(1)'],
    ['voice!', '(voice!)'],
    ['voice as any', '(voice as any)'],
    ['[a, (b)]', '[a, (b)]'],
];

describe('a track option set then removed', () => {
    test.each(RECEIVERS)('lead: %s', (value, receiver) => {
        const set = edited(`lead: ${value}\nb: c`, 'gain', 2);
        expect(set).toBe(`lead: ${receiver}.track({ gain: 2 })\nb: c`);
        expect(parseShoreline(set!).diagnostics).toEqual([]);
        const removed = edited(set!, 'gain', null);
        expect(removed).toBe(`lead: ${receiver}\nb: c`);
        expect(parseShoreline(removed!).diagnostics).toEqual([]);
    });
});

describe('a `.track(...)` behind `?.`, `!`, a type or parentheses', () => {
    test.each<[string, string, string]>([
        [
            "$saw('c2')?.track({ gain: 1 })",
            "$saw('c2')?.track({ gain: 2 })",
            "$saw('c2')",
        ],
        [
            "$saw('c2').track?.({ gain: 1 })",
            "$saw('c2').track?.({ gain: 2 })",
            "$saw('c2')",
        ],
        [
            '(a + b)?.track({ gain: 1 })',
            '(a + b)?.track({ gain: 2 })',
            '(a + b)',
        ],
        [
            "$saw('c2').track({ gain: 1 })!",
            "$saw('c2').track({ gain: 2 })!",
            "$saw('c2')!",
        ],
        [
            "$saw('c2').track({ gain: 1 }) as any",
            "$saw('c2').track({ gain: 2 }) as any",
            "$saw('c2') as any",
        ],
        [
            "(($saw('c2')).track({ gain: 1 }))",
            "(($saw('c2')).track({ gain: 2 }))",
            "(($saw('c2')))",
        ],
        [
            '(a?.track({ gain: 1 })).scope()',
            '(a?.track({ gain: 2 })).scope()',
            '(a?.track()).scope()',
        ],
        [
            'a.track({ gain: 1 })?.scope()',
            'a.track({ gain: 2 })?.scope()',
            'a.track()?.scope()',
        ],
        ['(a.track)({ gain: 1 })', '(a.track)({ gain: 2 })', 'a'],
        [
            "(($saw('c2')).track)({ gain: 1 })",
            "(($saw('c2')).track)({ gain: 2 })",
            "($saw('c2'))",
        ],
        ['(a?.track)({ gain: 1 })', '(a?.track)({ gain: 2 })', 'a'],
        ['(a.track!)({ gain: 1 })', '(a.track!)({ gain: 2 })', 'a'],
        ['a.track!({ gain: 1 })', 'a.track!({ gain: 2 })', 'a'],
        ['(a.track as any)({ gain: 1 })', '(a.track as any)({ gain: 2 })', 'a'],
        [
            '(a.track)({ gain: 1 }).scope()',
            '(a.track)({ gain: 2 }).scope()',
            '(a.track)().scope()',
        ],
        ['a.track(({ gain: 1 }))', 'a.track(({ gain: 2 }))', 'a'],
        ['a.track({ gain: (1) })', 'a.track({ gain: (2) })', 'a'],
    ])('%s', (value, set, removed) => {
        const source = `lead: ${value}`;
        expect(edited(source, 'gain', 2)).toBe(`lead: ${set}`);
        expect(edited(source, 'gain', null)).toBe(`lead: ${removed}`);
        for (const text of [set, removed]) {
            expect(parseShoreline(`lead: ${text}`).diagnostics).toEqual([]);
        }
    });

    test('the last send goes with the parentheses around its method', () => {
        expect(
            edited('lead: (z.track)({ sends: [a, 1] })', 'sends', null),
        ).toBe('lead: z');
    });

    test('an option is added before any comma or bracket around the last', () => {
        expect(edited('lead: a.track({ pan: (x) })', 'gain', 2)).toBe(
            'lead: a.track({ pan: (x), gain: 2 })',
        );
        expect(edited('lead: a.track(/* ( */ { pan: 1, })', 'gain', 2)).toBe(
            'lead: a.track(/* ( */ { pan: 1, gain: 2 })',
        );
    });
});

describe('sends beside parenthesised sends', () => {
    const sends = (list: string, bus: string, level: number | null) => {
        const source = `lead: x.track({ sends: ${list} })`;
        return applied(
            source,
            computeTrackSendEdit(
                source,
                0,
                'lead',
                bus,
                level,
                false,
                BUSES,
                CODE_STYLE,
            ),
        )?.slice('lead: x'.length);
    };

    test.each<[string, string, number | null, string]>([
        ['[(a), b]', 'a', null, '.track({ sends: [b] })'],
        ['[(a), (b)]', 'b', null, '.track({ sends: [(a)] })'],
        ['[(a), (b)]', 'a', null, '.track({ sends: [(b)] })'],
        ['[b, (c)]', 'a', 2, '.track({ sends: [b, (c), [a, 2]] })'],
        ['[b, (c),]', 'a', 2, '.track({ sends: [b, (c), [a, 2]] })'],
        ['(b)', 'a', 2, '.track({ sends: [(b), [a, 2]] })'],
        ['(a)', 'a', 2, '.track({ sends: [a, 2] })'],
        ['[b, (a)]', 'a', 2, '.track({ sends: [b, [a, 2]] })'],
        ['([a, 1])', 'a', 2, '.track({ sends: ([a, 2]) })'],
        ['(a)', 'a', null, ''],
        ['[a /* , */, b]', 'a', null, '.track({ sends: [b] })'],
    ])('%s: %s at %s', (list, bus, level, expected) => {
        expect(sends(list, bus, level)).toBe(expected);
    });
});

describe('the main gain', () => {
    const master = (source: string, value = 4) =>
        applied(source, computeSetMainGainEdit(source, value));

    test.each([
        ['$setMainGain?.(1)', '$setMainGain?.(4)'],
        ['$setMainGain((1))', '$setMainGain((4))'],
        ['($setMainGain(1))', '($setMainGain(4))'],
        ['$setMainGain(1)!', '$setMainGain(4)!'],
    ])('%s is rewritten', (source, expected) => {
        expect(master(source)).toBe(expected);
    });

    test.each([
        'on && $setMainGain(1)',
        '$setMainGain(1 as any)',
        '$setMainGain(1',
        '$setMainGain(1) foo',
        'lead: $saw("c2")\n/* unfinished',
        'lead:',
        'lead: a +',
        'lead: await',
        'const x =',
        'if (on)',
        'await',
    ])('%s is left alone', (source) => {
        expect(master(source)).toBeNull();
    });
});

describe('a group collapsed', () => {
    /** `source` with its last `$cGroup` collapsed or opened, or null. */
    const collapseLast = (
        source: string,
        collapsed: boolean,
        layout = LAYOUT,
    ) => {
        const edit = groupCollapseEdit(
            source,
            source.lastIndexOf('$cGroup'),
            collapsed,
            layout,
        );
        return edit && applied(source, edit);
    };

    test.each([
        [
            'replaces the literal it has',
            "const g = $cGroup('Filter', { collapsed: false });",
            "const g = $cGroup('Filter', { collapsed: true });",
        ],
        [
            'appends its params when it has none',
            "const g = $cGroup('Filter');",
            "const g = $cGroup('Filter', { collapsed: true });",
        ],
        [
            'adds the property to params without one',
            "const p = $cGroup('P');\nconst g = $cGroup('Filter', { group: p });",
            "const p = $cGroup('P');\nconst g = $cGroup('Filter', { group: p, collapsed: true });",
        ],
        [
            'adds the property in the layout of its params',
            "const p = $cGroup('P');\nconst g = $cGroup('Filter', {\n  group: p,\n});",
            "const p = $cGroup('P');\nconst g = $cGroup('Filter', {\n  group: p,\n  collapsed: true,\n});",
        ],
        [
            'adds the property with the line ending of the code',
            "const p = $cGroup('P');\r\nconst g = $cGroup('Filter', {\r\n  group: p,\r\n});",
            "const p = $cGroup('P');\r\nconst g = $cGroup('Filter', {\r\n  group: p,\r\n  collapsed: true,\r\n});",
        ],
        [
            'leaves a state that is not a literal',
            "$cGroup('Filter', { collapsed: 1 });",
            null,
        ],
        [
            'leaves a state written as a shorthand',
            "$cGroup('Filter', { collapsed });",
            null,
        ],
    ])('%s', (_, source, expected) => {
        expect(collapseLast(source, true)).toBe(expected);
    });

    test('breaks params that would pass the print width', () => {
        expect(
            collapseLast("const g = $cGroup('A long group label');", true, {
                ...LAYOUT,
                printWidth: 40,
            }),
        ).toBe(
            "const g = $cGroup('A long group label', {\n  collapsed: true,\n});",
        );
    });
});

describe('a group collapsed in broken code', () => {
    const collapsed = (source: string) => {
        const edit = groupCollapseEdit(
            source,
            source.indexOf('$cGroup'),
            true,
            LAYOUT,
        );
        return edit && applied(source, edit);
    };

    test('keeps the types beside it', () => {
        const before = 'foo(\nconst g = ';
        const group = "$cGroup('G', { group: $cGroup('P') as any })";
        expect(collapsed(`${before}${group}`)).toBe(
            `${before}$cGroup('G', { group: $cGroup('P') as any, collapsed: true })`,
        );
        // Inside the broken statement too, where only the call itself parses.
        expect(collapsed("foo($cGroup('G', { x: (v as any) })")).toBe(
            "foo($cGroup('G', { x: (v as any), collapsed: true })",
        );
        expect(collapsed("foo(\nconst g = $cGroup('G', {} as any)")).toBeNull();
        expect(collapsed("foo($cGroup('G', { x: v as any y: 1 }")).toBeNull();
    });

    test('writes the last of a repeated property', () => {
        expect(
            collapsed("$cGroup('G', { collapsed: true, collapsed: false })"),
        ).toBe("$cGroup('G', { collapsed: true, collapsed: true })");
    });
});
