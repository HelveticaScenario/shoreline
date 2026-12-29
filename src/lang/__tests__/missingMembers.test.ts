import { describe, expect, test } from 'vitest';
import { DIAGNOSTIC_CODES, MISSING_MEMBERS } from '@shoreline/lang';
import { errorsIn } from './errorsIn';

const says = (on: 'global' | '$v' | 'picture', name: string) => [
    name,
    DIAGNOSTIC_CODES.VIDEO,
    MISSING_MEMBERS[on].get(name),
];

describe('a name that the globals, $v or a picture lack says what to write', () => {
    test.each([
        ['$v.out($v.osc(1))', '$v', 'out'],
        ['const p = $v.feedback((prev) => prev.hue(0.1))', '$v', 'feedback'],
        ['const b = $v.buffer()\nshow: b.read().hue(0.1)', '$v', 'buffer'],
        ['$v!.out($v.osc(1))', '$v', 'out'],
        ['const show = $v.out', '$v', 'out'],
        ['const v = $v\nv.out(v.osc(1))', '$v', 'out'],
        ['const v = $v\nconst w = v\nw.buffer()', '$v', 'buffer'],
        ['const { out } = $v\nout($v.osc(1))', '$v', 'out'],
        ['const { osc, feedback: loop } = $v', '$v', 'feedback'],
        ['const v = $v\nconst { out = 1 } = v', '$v', 'out'],
        ['let out\n;({ out } = $v)', '$v', 'out'],
        ['back: $v.out($v.osc(1))', '$v', 'out'],
        ['const f = () => $v.out($v.osc(1))', '$v', 'out'],
        ['$v.osc(1).out()', 'picture', 'out'],
        ['$v.osc(1)?.out()', 'picture', 'out'],
        ['$scopeXY($sine(1))', 'global', '$scopeXY'],
        ['beam: $scopeXY($sine(1))', 'global', '$scopeXY'],
        ['beam: $scopeXY($sine(1)).hue(0.1)', 'global', '$scopeXY'],
        ['beam$1: $scopeXY($sine(1))\nshow: $v.src(1)', 'global', '$scopeXY'],
        ['back: $v.osc(1).mult($scopeXY($sine(1)))', 'global', '$scopeXY'],
        ['const s = $scopeXY($sine(1))\nbeam: s.r', 'global', '$scopeXY'],
        ['const s = $scopeXY\nbeam: s($sine(1))', 'global', '$scopeXY'],
        ['const kit = { $scopeXY }', 'global', '$scopeXY'],
        ['const f = () => $scopeXY!($sine(1))', 'global', '$scopeXY'],
        ['$v.scopeXY($sine(1)).hue(0.1).out()', 'picture', 'out'],
        ["$v.video('/a.mp4').out()", 'picture', 'out'],
        ['back: $v.osc(1).out()', 'picture', 'out'],
        ['back: $v.osc(1).out().track({ x: 1 })', 'picture', 'out'],
        ['back: $v.osc(1)\nback.out()', 'picture', 'out'],
        ['const p = $v.osc(1)\np.out()', 'picture', 'out'],
        ['const { out } = $v.osc(1)', 'picture', 'out'],
        ['const f = (p: VideoSignal) => p.out()', 'picture', 'out'],
        ['let tape\nshow: $v.osc(1).write(tape)', 'picture', 'write'],
        ['const b = $v.buffer()\nshow: b.write($v.osc(1))', '$v', 'buffer'],
    ] as const)('%s', (source, on, name) => {
        expect(errorsIn(source)).toEqual([says(on, name)]);
    });

    test('and says it of each one', () => {
        expect(
            errorsIn(
                'const tape = $v.buffer()\n$v.osc(1).add(tape.read()).write(tape).out()',
            ),
        ).toEqual([
            says('$v', 'buffer'),
            says('picture', 'write'),
            says('picture', 'out'),
        ]);
        expect(errorsIn('$scopeXY($sine(1)).out()')).toEqual([
            says('global', '$scopeXY'),
            says('picture', 'out'),
        ]);
    });
});

test('what the error says to label can be on the screen that $v.src(0) reads', () => {
    for (const shown of [
        '$v.osc(1).out()',
        '$v.out($v.osc(1))',
        '$scopeXY($sine(1))',
    ]) {
        expect(errorsIn(`${shown}\nloop$1: $v.src(0)`)).toHaveLength(1);
    }
});

test.each([
    '$saw(1).out()',
    'bass: $saw(1).out()',
    '$v.osc(1).toCV().out()',
    'bass: $saw(1)\nbass.out()',
    'x: $`0 2`.trans.out($`0 1`)',
    'const o = { out: 1, write: (n: number) => n }\no.write(o.out)',
    'const f = ($v: any) => $v.out($v.buffer())',
    'const buffer = $buffer($saw(1), 2)',
    'const { osc } = $v',
    'const $scopeXY = $v.scopeXY\nbeam: $scopeXY($sine(1))',
    'const f = ($scopeXY: any) => $scopeXY(1)',
    'const kit = { $scopeXY: 1 }\nconst n = kit.$scopeXY',
])('has nothing to say of %s', (source) => {
    expect(errorsIn(source)).toEqual([]);
});
