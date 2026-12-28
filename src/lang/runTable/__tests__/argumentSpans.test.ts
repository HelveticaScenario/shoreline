import { describe, expect, test } from 'vitest';
import { entries, resolutions, runTable } from './runTableHarness';

describe('argument spans', () => {
    test('are keyed by the offset a factory captures', () => {
        expect(entries("const a = 1\n  $sine('c4').scope()")).toEqual([
            "14 module freq='c4'",
        ]);
    });

    test('config keys are read by name, quoted or not', () => {
        expect(
            entries("$sine('c4', { 'phase': 0.25, [k]: 1 }).scope()"),
        ).toEqual(["0 module freq='c4' phase=0.25"]);
    });

    test('config accessors, methods and spreads are not read', () => {
        expect(
            entries("$sine('c4', { get phase() { return 1 }, fm() {}, ...o })"),
        ).toEqual(["0 module freq='c4'"]);
    });

    test('a signed number is a literal; any other prefix expression is not', () => {
        expect(
            entries(
                '$sine(-1).scope()\n$sine(+2).scope()\n$sine(-x).scope()\n$sine(!1).scope()',
            ),
        ).toEqual(['0 module freq=-1', '18 module freq=+2']);
    });

    test('a chain call is its module, with the receiver as first argument', () => {
        expect(
            entries(
                "$saw('c3').lpf('800hz', 2).scope()\n$('c*4').tr808.kick({ decay: 2 }).scope()\nfoo.notAModule(1)",
            ),
        ).toEqual([
            "0 module freq='c3'",
            "11 module cutoff='800hz' resonance=2",
            "35 pattern source='c*4'",
            '50 module decay=2',
        ]);
    });

    test('a dotted callee resolves to the module it names', () => {
        const [kick808, kick909] = entries(
            "$tr808.kick('c1').scope()\n$tr909.kick('c1').scope()",
        );
        expect(kick808).toMatch(/^7 module trigger=/);
        expect(kick909).toMatch(/^33 module trigger=/);
    });

    test('array elements are recorded up to the first spread', () => {
        expect(entries("$sine(['c4', , 'e4', ...more, 'g4']).scope()")).toEqual(
            ["0 module freq.0='c4' freq.2='e4'"],
        );
    });

    test('arguments are recorded up to the first spread', () => {
        expect(entries("$sine(...pitch, 'c4', { phase: 1 })")).toEqual([]);
    });

    test('nor are those of a pattern call or method', () => {
        expect(entries("$(...a, 'c')\n$`c`.beat(...a, 8)")).toEqual([
            '14 pattern source=`c`',
        ]);
    });

    test('an id option is not read', () => {
        expect(entries("$sine('c', { id: 'x' })")).toEqual([
            "0 module freq='c'",
        ]);
    });

    test('a module that takes no signal first is no chain method', () => {
        expect(entries('x.lorenz({ rate: 1 })')).toEqual([]);
    });

    test('only a bare $ call is the pattern builder', () => {
        expect(entries("$('a b')\nobj.$('c d')")).toEqual([
            "0 pattern source='a b'",
        ]);
    });

    test('a $ tagged template is keyed at its template', () => {
        expect(
            entries('$`a b`.fast(2)\nobj.$`c d`\nconst x = $ `e f`'),
        ).toEqual([
            '1 pattern source=`a b`',
            '7 pattern factor=2',
            '38 pattern source=`e f`',
        ]);
    });

    test('pattern methods are the ones with named arguments, not inherited names', () => {
        expect(entries("$('a b').fast(2).constructor(5).toString(3)")).toEqual([
            "0 pattern source='a b'",
            '9 pattern factor=2',
        ]);
    });

    test('a .shift link, with or without a mode, names its argument', () => {
        expect(
            entries(
                "const p = $`c`\np.shift('0 2')\np.shift.out(-1)\nother.shift('0')",
            ),
        ).toEqual([
            '11 pattern source=`c`',
            "17 pattern volts='0 2'",
            '38 pattern volts=-1',
        ]);
    });

    test('a .trans link, with or without a mode, names its argument', () => {
        expect(
            entries(
                "const p = $`c`\np.trans('0 2')\np.trans.squeeze('0 4')\nother.trans('0')",
            ),
        ).toEqual([
            '11 pattern source=`c`',
            "17 pattern rhs='0 2'",
            "38 pattern rhs='0 4'",
        ]);
    });

    test('pattern method arguments go by the names the methods use', () => {
        expect(
            entries("$arrange([1, $`c`]).struct('t f').beat('0,4', 8)"),
        ).toEqual([
            '14 pattern source=`c`',
            "20 pattern boolPattern='t f'",
            "34 pattern t='0,4' div=8",
        ]);
    });

    test.each([
        ["$`c`.slow('<1 2>')", "5 pattern factor='<1 2>'"],
        ["$`c`.glide('1')", "5 pattern g='1'"],
    ])('%s', (source, method) => {
        expect(entries(source)[1]).toBe(method);
    });

    test('a pattern defined by itself ends the search', () => {
        expect(entries('const p = p.fast(2)\nconst q = q')).toEqual([]);
    });

    test('casts, non-null marks and parentheses do not hide a literal', () => {
        expect(
            entries(
                "$sine(('c4') as string)\n$sine('d4'!)\n$sine(<string>'e4')\n$sine('f4' satisfies string)",
            ),
        ).toEqual([
            "0 module freq='c4'",
            "24 module freq='d4'",
            "37 module freq='e4'",
            "57 module freq='f4'",
        ]);
    });

    test('a ?. chain keeps its spans', () => {
        expect(entries("a?.lpf('800hz')")).toEqual(["3 module cutoff='800hz'"]);
    });
});

describe('a := name gives its literal to each call that uses it', () => {
    test.each([
        ['in place', "$sine(x := 'c')", ["0 module freq='c'"]],
        [
            'in a later call',
            "{ $sine(x := 'c'); $saw(x) }",
            ["2 module freq='c'", "19 module freq='c'"],
        ],
        [
            'inside a function, where it is declared above the call',
            "const f = () => $sine(x := 'c').amp($saw(x))",
            ["16 module freq='c'", "36 module freq='c'"],
        ],
        [
            'as an array',
            "$sine(x := ['c4', 'e4'])",
            ["0 module freq=['c4', 'e4']"],
        ],
        [
            'but not as an options object',
            '$sine(0, o := { phase: 0.5 })',
            ['0 module freq=0'],
        ],
        [
            'as a pattern with methods',
            "$saw((seq := $`c`).fast('<1 2>'))",
            ['14 pattern source=`c`', "19 pattern factor='<1 2>'"],
        ],
        ['but not through another name', "$sine(x := (y := 'c'))", []],
        [
            'but not once it is reassigned',
            "const k = [x := 'c']\nx = 'd'\n$sine(x)",
            [],
        ],
    ])('%s', (_how, source, expected) => {
        expect(entries(source)).toEqual(expected);
    });

    test.each([
        [
            'declared above',
            "{ $saw(root := 'c4'); $(`${root} e4`) }",
            ["'c4'@0+2"],
        ],
        ['in place', "$(`${x := 'c4'} e4`)", ["'c4'@0+2"]],
        [
            'in place under a cast',
            "$(`${(x := 'c4') as string} e4`)",
            ["'c4'@0+2"],
        ],
        [
            'holding a template',
            "{ $saw(root := 'c4'); $(`g4 ${p := `${root} e4`}`) }",
            ['`${root} e4`@3+5'],
        ],
        [
            'after one holding a number',
            "{ $saw(n := 12); $saw(r := 'c4'); $(`${n} ${r}`) }",
            ["'c4'@3+2"],
        ],
    ])('in a template, %s', (_where, source, expected) => {
        expect(resolutions(source)).toEqual(expected);
    });
});

describe('template interpolation', () => {
    test('a number written in place counts as the text it prints', () => {
        expect(
            resolutions("const root = 'c4'\n$(`${0x10} ${root} e4`)"),
        ).toEqual(["'c4'@3+2"]);
    });

    test('a const holding a number counts toward later offsets, unredirected', () => {
        expect(
            resolutions(
                "const n = 0x10\nconst m = -2\nconst root = 'c4'\n$(`${n} ${m} ${root}`)",
            ),
        ).toEqual(["'c4'@6+2"]);
    });

    test('a const template is redirected into only when all of it redirects', () => {
        expect(
            resolutions(
                "const n = 4\nconst pat = `c${n} e4`\nconst root = 'g4'\n$(`${pat} ${root}`)",
            ),
        ).toEqual(["'g4'@6+2"]);
        expect(
            resolutions(
                "const root = 'c4'\nconst pat = `${root} e4`\n$(`${pat} g4`)",
            ),
        ).toEqual(['`${root} e4`@0+5']);
    });

    test('a const inside a function resolves where it is in scope', () => {
        expect(
            resolutions(
                "function voice() {\n  const inner = 'e4'\n  return $(`${inner} c4`)\n}",
            ),
        ).toEqual(["'e4'@0+2"]);
    });

    test('nothing after a value of unknown length is placed', () => {
        expect(resolutions("const a = 'c4'\n$(`${a} ${f()} ${a}`)")).toEqual([
            "'c4'@0+2",
        ]);
    });

    test('templates of templates are read once each', () => {
        const names = Array.from({ length: 60 }, (_, i) => `t${i}`);
        const source = [
            "const t0 = 'c'",
            ...names
                .slice(1)
                .map((name, i) => `const ${name} = \`\${t${i}}\${t${i}}\``),
            '$(`${t59} e`)',
        ].join('\n');
        const [found] = runTable(source).interpolations.slice(-1);
        expect(found.parts).toHaveLength(1);
        expect(found.parts[0].evaluatedLength).toBe(2 ** 59);
        const { nestedResolutions: halves } = found.parts[0];
        expect(halves?.map((half) => half.evaluatedStart)).toEqual([
            0,
            2 ** 58,
        ]);
        expect(() => structuredClone(found)).not.toThrow();
    });

    test('templates that hold each other are not placed', () => {
        expect(
            resolutions('const a = `${b}`\nconst b = `${a}`\n$(`${a}`)'),
        ).toEqual([]);
    });

    test('templates come in the order they are written', () => {
        const source = "const n = '2'\n$(`${n} c`).fast(`${n} 3`)";
        expect(
            runTable(source).interpolations.map(({ span }) =>
                source.slice(span.start, span.end),
            ),
        ).toEqual(['`${n} c`', '`${n} 3`']);
    });

    test('an escape counts as the one character it stands for', () => {
        expect(resolutions("const root = 'c4'\n$(`a\\n${root} e4`)")).toEqual([
            "'c4'@2+2",
        ]);
    });
});
