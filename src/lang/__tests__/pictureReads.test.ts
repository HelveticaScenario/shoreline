import { describe, expect, test } from 'vitest';
import { DIAGNOSTIC_CODES } from '@shoreline/lang';
import { errorsIn } from './errorsIn';

const NOT_WRITTEN =
    '`$v.src` needs the number of a picture, 0 to 15, written in place, as in `$v.src(1)`';
const notANumber = (given: number) =>
    `\`$v.src\` takes the number of a picture, a whole number from 0 to 15, got ${given}`;
const unplayed = (picture: number) =>
    `No track plays into picture ${picture}. End the label of a picture in \`$${picture}\`, as in \`loop$${picture}: $v.osc(10)\`.`;
const NO_SCREEN =
    'Nothing plays into the screen, which `$v.src(0)` reads. Label a picture to show it, as in `back: $v.osc(10)`.';

describe('$v.src', () => {
    test.each([
        ['a picture above', 'loop$1: $v.osc(10)\nshow: $v.src(1)'],
        ['a picture below', 'show: $v.src(1)\nloop$1: $v.osc(10)'],
        ['its own picture', 'loop$1: $v.src(1).scale(1.01)'],
        ['a muted picture', '_loop$1: $v.osc(10)\nshow: $v.src(1)'],
        ['the screen', 'back: $v.osc(10)\nloop$1: $v.src(0)'],
        ['the screen it is on', 'back: $v.src(0).add($v.osc(10))'],
        ['a screen with a number', 'back$0: $v.src(0)'],
        [
            'a scope on the screen',
            'beam: $v.scopeXY($sine(1))\nloop$1: $v.src(0)',
        ],
        ['a cast number', 'loop$1: $v.osc(10)\nshow: $v.src(1 as const)'],
        [
            'the picture of a group',
            'dot$shapes: $v.osc(10)\nshapes$1: $v.group()\nshow: $v.src(1)',
        ],
        ['its edge', "loop$1: $v.src(1, { edge: 'repeat' })"],
    ])('reads %s', (_, source) => {
        expect(errorsIn(source)).toEqual([]);
    });

    test.each([
        ['$v.src()', 'src', NOT_WRITTEN],
        ['$v.src(n)', 'n', NOT_WRITTEN],
        ["$v.src('1')", "'1'", NOT_WRITTEN],
        ['$v.src(0 + 1)', '0 + 1', NOT_WRITTEN],
        ['$v.src(...[1])', '...[1]', NOT_WRITTEN],
        ['$v.src(16)', '16', notANumber(16)],
        ['$v.src(-1)', '-1', notANumber(-1)],
        ['$v.src(0.5)', '0.5', notANumber(0.5)],
        ['$v.src(2)', '2', unplayed(2)],
        ['$v.src(1).add($v.src(3))', '3', unplayed(3)],
        ["$v!.src(16, { edge: 'repeat' })", '16', notANumber(16)],
    ])('says what is wrong with %s', (call, text, message) => {
        expect(
            errorsIn(`const n = 1\nloop$1: $v.osc(10)\nshow: ${call}`),
        ).toEqual([[text, DIAGNOSTIC_CODES.VIDEO, message]]);
    });

    test.each([
        ['const v = $v', 'v.src'],
        ['const { src } = $v', 'src'],
        ['const { src: read } = $v', 'read'],
        ['const s = $v.src', 's'],
        ['const v = $v, { src } = v, again = src', 'again'],
    ])('is the same function with %s', (held, src) => {
        const errors = (call: string) =>
            errorsIn(`${held}\nloop$1: $v.osc(10)\nshow: ${call}.hue(0.1)`);
        expect(errors(`${src}(1)`)).toEqual([]);
        expect(errors(`${src}(3)`)).toEqual([
            ['3', DIAGNOSTIC_CODES.VIDEO, unplayed(3)],
        ]);
        expect(errors(`${src}()`)).toEqual([
            [src.split('.').at(-1), DIAGNOSTIC_CODES.VIDEO, NOT_WRITTEN],
        ]);
    });

    test('needs a track in code that no track uses', () => {
        expect(errorsIn('back: $v.osc(10)\nconst unused = $v.src(2)')).toEqual([
            ['2', DIAGNOSTIC_CODES.VIDEO, unplayed(2)],
        ]);
    });

    test.each([
        ['nothing', ''],
        ['a scope without a label', '$v.scopeXY($sine(1))\n'],
        ['a preview', '$v.osc(10).preview()\n'],
        [
            'a picture in a group',
            'dot$shapes: $v.osc(10)\nshapes$2: $v.group()\n',
        ],
    ])('needs more on the screen than %s to read it', (_, line) => {
        expect(errorsIn(`${line}loop$1: $v.src(0)`)).toEqual([
            ['0', DIAGNOSTIC_CODES.VIDEO, NO_SCREEN],
        ]);
    });

    test('does not read the channel of a sound', () => {
        expect(errorsIn('bass$1: $saw(1)\nshow: $v.src(1)')).toEqual([
            ['1', DIAGNOSTIC_CODES.VIDEO, unplayed(1)],
        ]);
    });

    test.each([
        ['member', 'const o = { p: $v.osc(1) }\nloop$1: o.p'],
        ['list element', 'const l = [$v.osc(1)]\nloop$1: l[0]'],
        ['name that is not declared', 'loop$1: undeclared'],
        ['track that only reads itself', 'loop$1: loop'],
    ])('leaves a track whose value is a %s to its own error', (_, track) => {
        expect(errorsIn(`${track}\nshow: $v.src(1)`)).toEqual([]);
        expect(errorsIn(`${track}\nshow: $v.src(2)`)).toEqual([
            ['2', DIAGNOSTIC_CODES.VIDEO, unplayed(2)],
        ]);
    });

    test.each([
        'show: $v.src(1)\nloop$1:',
        'loop$1:\nshow: $v.src(1)',
        'loop$1: $v.src(1).\nshow: $v.src(1)',
        'loop$1: const\nshow: $v.src(1)',
    ])('leaves a track still being written to its own error: %s', (source) => {
        const errors = errorsIn(source);
        expect(errors.map(([, code]) => code)).toEqual([
            DIAGNOSTIC_CODES.SYNTAX,
        ]);
    });

    test.each([
        'bass: $saw(1)\nbeam$1: $v.scopeXY(bass)\nhold$2: $v.src(0)',
        "beam$1: $v.scopeXY($sine('c3'))\ntrail$2: $v.src(1).add($v.src(0))",
        '$v.setEndOfChainCb((mix) => mix.add($v.scopeXY($sine(1))))\nhold$2: $v.src(0)',
    ])('counts no scope that is off the screen: %s', (source) => {
        expect(errorsIn(source)).toEqual([
            ['0', DIAGNOSTIC_CODES.VIDEO, NO_SCREEN],
        ]);
    });

    test("is the library's alone", () => {
        expect(
            errorsIn(
                'const f = ($v: any) => $v.src(20)\nconst o = { src: (n: number) => n }\no.src(20)\nconst { src } = o\nsrc(20)\nconst g = ({ src }: any) => src(20)',
            ),
        ).toEqual([]);
    });
});
