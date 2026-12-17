import { describe, expect, test } from 'vitest';
import { setUpDiagnostics } from './diagnosticsHarness';

const { errorsIn } = setUpDiagnostics();

describe('a track with the name of a global', () => {
    test.each([
        ['console', 'console.log(1)'],
        ['console', "console('x')"],
        ['console', 'console[0].nope'],
        ['Object', 'Object.keys({})'],
        ['Map', 'new Map<string, number>()'],
        ['parseInt', "const n = parseInt('1')\nn"],
        ['Array', ';[] instanceof Array'],
        ['NaN', 'const n: number = NaN\nn'],
        ['NaN', 'const o: { n: number } = { n: NaN }\no'],
        ['NaN', 'const f = (n: number) => n\nf(NaN)'],
        ['NaN', 'NaN + 1'],
        ['NaN', '2 * NaN'],
        ['console', 'const o = { ...console }\no.log(1)'],
        ['console', 'const o: Console = { ...console }\no'],
        ['console', 'const f = (o: Console) => o\nf({ ...console })'],
        ['Math', 'const o: Math = { abs: Math.abs, ...Math }\no'],
        ['Array', 'const f = (a: number[]) => a\nf([1, ...Array])'],
        ['console', 'const { log, ...rest } = console\nlog(1)\nrest'],
        ['console', 'const o = { f: 1, ...console }\no.f.nope'],
        ['console', 'const o = { f: console }\no.f.nope'],
        ['Array', 'const a = [...Array, $saw(1)]\na[1].nope()'],
    ])('%s is one error, with none in %j', async (name, use) => {
        expect(
            (
                await errorsIn(`${name}: $saw(1)\nconst _check = {\n${use}\n}`)
            ).map(([code, text]) => [code, text]),
        ).toEqual([['SL2001', name]]);
    });

    test.each<[use: string, error: [unknown, string]]>([
        ['Math.abs(nope)', [2304, 'nope']],
        ['Math[nope]', [2304, 'nope']],
        ['const f = (Math: number) => Math.nope\nf(1)', [2339, 'nope']],
        ['console.nope', [2339, 'nope']],
        ["const n: number = 'x'\nn", [2322, 'n']],
        ['const o: Console = { ...{ n: 1 } }\no', [2740, 'o']],
        ['const o = { ...{ n: 1 } }\no.nope', [2339, 'nope']],
    ])('hides no error about anything else: %j', async (use, error) => {
        expect(
            (await errorsIn(`Math: $saw(1)\nconst _check = {\n${use}\n}`)).map(
                ([code, text]) => [code, text],
            ),
        ).toEqual([['SL2001', 'Math'], error]);
    });

    test.each<[patch: string, error: [unknown, string]]>([
        [
            'console: $saw(1)\nconst o = { ...console, f: $saw(1) }\nconst _c = o.f.nope()',
            [2339, 'nope'],
        ],
        [
            'console: $saw(1)\nconst o = { ...console, f: 1 }\nconst n: string = o.f',
            [2322, 'n'],
        ],
        [
            'Array: $saw(1)\nconst a = [$saw(1), ...Array]\nconst _c = a[0].nope()',
            [2339, 'nope'],
        ],
    ])(
        'spread in a list or object hides no error about what is written beside it: %j',
        async (patch, error) => {
            expect(
                (await errorsIn(patch)).map(([code, text]) => [code, text]),
            ).toEqual([['SL2001', patch.slice(0, patch.indexOf(':'))], error]);
        },
    );

    test('that is refused hides no error about another track', async () => {
        expect(
            (
                await errorsIn(
                    'console: $saw(1)\nkick: $saw(2)\nconst _c = kick.nope',
                )
            ).map(([code, text]) => [code, text]),
        ).toEqual([
            ['SL2001', 'console'],
            [2339, 'nope'],
        ]);
    });
});
