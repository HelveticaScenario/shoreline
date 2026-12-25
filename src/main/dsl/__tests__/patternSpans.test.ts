/** A run says where the sources of each pattern are written in the patch. */

import { describe, expect, test } from 'vitest';
import { execPatch, findModules } from './patchQueries';
import { literalTexts } from './runPatch';

describe('the sources of a pattern', () => {
    test.each<[what: string, source: string, texts: Record<string, string>]>([
        ['a pattern', `out: $("c4 e4")`, { pattern: '"c4 e4"' }],
        [
            'a tagged template through a const',
            'const root = "c4"\nconst seq = $`${root} e4`.fast("2 4")\nout: seq',
            { 'pattern.0': '`${root} e4`', 'pattern.1': '"2 4"' },
        ],
        [
            '.fast by a number, which is no source',
            `out: $("c4 e4").fast(2)`,
            { 'pattern.0': '"c4 e4"' },
        ],
        [
            '.slow',
            `out: $("c4 e4").slow("<1 2>")`,
            { 'pattern.0': '"c4 e4"', 'pattern.1': '"<1 2>"' },
        ],
        [
            '.struct',
            `const pat = $("c4 e4").struct("x ~ x x")\nout: pat`,
            { 'pattern.0': '"c4 e4"', 'pattern.1': '"x ~ x x"' },
        ],
        [
            '.beat',
            `const pat = $("c2").beat("0,7", "<16 8>")\nout: pat`,
            {
                'pattern.0': '"c2"',
                'pattern.1': '"0,7"',
                'pattern.2': '"<16 8>"',
            },
        ],
        [
            '.beat with only its count a pattern',
            `out: $("c2").beat(0, "<16 8>")`,
            { 'pattern.0': '"c2"', 'pattern.1': '"<16 8>"' },
        ],
        [
            '.glide',
            `const pat = $("c4 e4").glide("0 0.25")\nout: pat`,
            { 'pattern.0': '"c4 e4"', 'pattern.1': '"0 0.25"' },
        ],
        [
            '.kit',
            `out: $("bd sd").kit(["bd", "sd"])`,
            { 'pattern.0': '"bd sd"' },
        ],
        [
            '.trans without a scale',
            `out: $('c4 e4').trans('0 7')`,
            { 'pattern.0': `'c4 e4'`, 'pattern.1': `'0 7'` },
        ],
        [
            '.trans of a scale in a const',
            `const p1 = $('0 1 2 3').scale('c(maj)')\n` +
                `out: p1.trans('7').trans.squeeze('{0 1 2 3}%2')`,
            {
                'pattern.0': `'0 1 2 3'`,
                'pattern.1': `'7'`,
                'pattern.2': `'{0 1 2 3}%2'`,
            },
        ],
        [
            'a chain through two consts',
            `const p1 = $('0 1 2 3').scale('c(maj)')\n` +
                `const p2 = p1.trans('0,2')\n` +
                `const p3 = p2.trans('1')\n` +
                'out: p3',
            {
                'pattern.0': `'0 1 2 3'`,
                'pattern.1': `'0,2'`,
                'pattern.2': `'1'`,
            },
        ],
        [
            'an arrangement',
            `out: $arrange([1, $('c4')], [2, $('e4').fast('2 4')])`,
            { 'pattern.0': `'c4'`, 'pattern.1': `'e4'`, 'pattern.2': `'2 4'` },
        ],
        [
            'a source not written at its call, which keeps its number',
            `const text = ['c4', 'e4'].join(' ')\nout: $(text).fast('2 4')`,
            { 'pattern.1': `'2 4'` },
        ],
    ])('%s', (_what, source, texts) => {
        expect(Object.values(literalTexts(source))).toEqual([texts]);
    });

    test('.scale accepts a reassigned string variable as source', () => {
        // `$(pat).scale(key)` with a reassigned `pat` must consume the
        // variable's runtime (last-assigned) value.
        const source =
            "const key = 'c(maj)'\n" +
            "let pat = '<0 2 4>*16'\n" +
            "pat = '<0 2 <4!2 5>>*16'\n" +
            'out: $(pat).scale(key)';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            pattern: { source: string };
        };
        expect(pattern.__kind).toBe('ScalePattern');
        // The last assignment wins — $ parsed the reassigned value.
        expect(pattern.pattern.source).toBe('<0 2 <4!2 5>>*16');
    });
});
