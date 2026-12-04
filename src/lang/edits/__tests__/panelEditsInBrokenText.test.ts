import { describe, expect, test } from 'vitest';

import { computeSetMainGainEdit, computeTrackStateEdit } from '@shoreline/lang';
import { PROPS, applied, edited } from './trackEdits';

/** Text that does not parse, and typed code around it that does. */
const BROKEN: [name: string, before: string, after: string][] = [
    ['an unfinished call', '', '\nfoo('],
    ['an unfinished call above', 'foo(\n', ''],
    ['a declaration without a name', 'const = 3\n', ''],
    [
        'typed functions and an unfinished call',
        'function f(x: number): number { return x }\nconst g = <T,>(x: T): T => x\nfoo(\n',
        '\ninterface A { b: string }\n',
    ],
    ['an unfinished track below', '', '\nbass: $saw('],
    ['an unclosed brace', '', '\nfunction f(x: number): number {'],
];

describe('typed code beside text that does not parse', () => {
    test.each(BROKEN)('%s: an option is added', (_name, before, after) => {
        expect(edited(`${before}lead: f as any${after}`, 'gain', 2)).toBe(
            `${before}lead: (f as any).track({ gain: 2 })${after}`,
        );
    });

    const [, before, after] = BROKEN.at(-1)!;
    const patch = (text: string) => `${before}${text}${after}`;

    test.each<[string, number | null, string]>([
        [
            'f.track({ pan: x as any })',
            2,
            'f.track({ pan: x as any, gain: 2 })',
        ],
        ['f.track({ pan: x! })', 2, 'f.track({ pan: x!, gain: 2 })'],
        ['f.track({ gain: 1, pan: x! })', null, 'f.track({ pan: x! })'],
        ['f.track<T>({ gain: 1 })', 2, 'f.track<T>({ gain: 2 })'],
        ['(f as any).track({ gain: 1 })', null, '(f as any)'],
        ['v := f<number>(1)', 2, '(v := f<number>(1)).track({ gain: 2 })'],
    ])('lead: %s, gain %s', (value, gain, expected) => {
        expect(edited(patch(`lead: ${value}`), 'gain', gain)).toBe(
            patch(`lead: ${expected}`),
        );
    });

    test('an option that is not there is no edit', () => {
        expect(edited(patch('lead: f as any'), 'gain', null)).toBeNull();
    });

    test('the main gain is rewritten in place', () => {
        const source = patch('$setMainGain(2)');
        expect(applied(source, computeSetMainGainEdit(source, 4))).toBe(
            patch('$setMainGain(4)'),
        );
    });

    test('a main gain added below an unfinished call is the one edited next', () => {
        const source = 'lead: f as any\nfoo(';
        const once = applied(source, computeSetMainGainEdit(source, 4))!;
        expect(once).toBe(`${source}\n$setMainGain(4)\n`);
        expect(applied(once, computeSetMainGainEdit(once, 5))).toBe(
            `${source}\n$setMainGain(5)\n`,
        );
    });

    test('two declarations of one name are no reason to guess', () => {
        expect(
            edited(
                'const a = 1\nconst a = 2\nlead: f.track({ pan: x as any })',
                'gain',
                2,
            ),
        ).toBe(
            'const a = 1\nconst a = 2\nlead: f.track({ pan: x as any, gain: 2 })',
        );
    });
});

describe('a track whose own statement does not parse', () => {
    test.each([
        'lead: a ? b :',
        'lead: a +',
        'lead: $saw(',
        'lead: f.track({ pan: x as any',
        'lead: f.track({ pan: x as any pan: 1 })',
        'lead: f.track({ pan: x! gain: 1 })',
        'lead: f.track({ gain: 1 }).lpf(',
        'lead: x! + y +',
        'lead: x! + y +\nbass: c',
        'lead: a..track({ gain: 1 })',
        'lead: a as any foo',
        'lead: a = 1 = 2',
        'lead: on ? a) : b',
        'lead: a) ? b : c',
        'lead: a) * b',
        'lead: a )\n  .lpf(1)',
        'lead: a )\n  .track({ gain: 1 })',
        'lead: (a! + b)) * c',
        'lead: f(a!])',
        'lead: )a',
        'lead: a! @ + b',
        'lead: a! ) @ + b',
        'lead: a!)\n  .lpf(',
        'lead: a! as',
    ])('%s takes no option', (source) => {
        for (const prop of PROPS) {
            expect(edited(source, prop, 2)).toBeNull();
            expect(edited(source, prop, null)).toBeNull();
        }
    });

    test.each<[string, string]>([
        ["on! ? $saw('c2') : b", "(on! ? $saw('c2') : b).track({ gain: 2 })"],
        ['x as any ? a : b', '(x as any ? a : b).track({ gain: 2 })'],
        ["$saw('c2') as any + b", "($saw('c2') as any + b).track({ gain: 2 })"],
        ['x! + y', '(x! + y).track({ gain: 2 })'],
        ['x!', '(x!).track({ gain: 2 })'],
        ['x satisfies any', '(x satisfies any).track({ gain: 2 })'],
        ['v := x!', '(v := x!).track({ gain: 2 })'],
        ['x!.lpf(1)', 'x!.lpf(1).track({ gain: 2 })'],
        ['(x)', '(x).track({ gain: 2 })'],
        ['f.track({ pan: x as any })', 'f.track({ pan: x as any, gain: 2 })'],
        ['a!.lpf(1).track({ gain: 1 })', 'a!.lpf(1).track({ gain: 2 })'],
        [
            'a!.lpf(1)\n  .track({ gain: 1 })',
            'a!.lpf(1)\n  .track({ gain: 2 })',
        ],
        [
            'a!.lpf(1).track({ gain: 1 }).scope()',
            'a!.lpf(1).track({ gain: 2 }).scope()',
        ],
    ])('lead: %s is edited whole before stray brackets', (value, expected) => {
        for (const stray of [
            ' )',
            ')',
            ' ) ]',
            '\t}; // end',
            ' )\nbass: $saw(',
            ' )\nbass: c',
        ]) {
            expect(edited(`lead: ${value}${stray}`, 'gain', 2)).toBe(
                `lead: ${expected}${stray}`,
            );
        }
    });

    test('its pan and sends join the `.track(...)` it has', () => {
        const source = 'lead: a!.lpf(1).track({ gain: 1 }) )';
        expect(edited(source, 'pan', 2)).toBe(
            'lead: a!.lpf(1).track({ gain: 1, pan: 2 }) )',
        );
        expect(edited(source, 'sends', 2)).toBe(
            'lead: a!.lpf(1).track({ gain: 1, sends: [a, 2] }) )',
        );
        expect(edited(source, 'gain', null)).toBe('lead: a!.lpf(1) )');
    });

    test('its offsets hold below other code', () => {
        const patch = (value: string) =>
            `const x = 1\r\nconst = 3\nlead: ${value} )\r\nb: c\n`;
        expect(edited(patch('a! + b'), 'pan', 2)).toBe(
            patch('(a! + b).track({ pan: 2 })'),
        );
    });

    test('one that parses, with broken text after it', () => {
        for (const after of ['; @', '\n@', ' // a\n)', ' /* a\n */ )']) {
            expect(edited(`lead: a! + b${after}`, 'gain', 2)).toBe(
                `lead: (a! + b).track({ gain: 2 })${after}`,
            );
        }
    });

    test('its mute and solo still write its label', () => {
        expect(
            applied(
                'lead: $saw(',
                computeTrackStateEdit('lead: $saw(', 0, 'lead', {
                    mute: true,
                    solo: false,
                }),
            ),
        ).toBe('_lead: $saw(');
    });
});
