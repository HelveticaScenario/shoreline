import { describe, expect, test } from 'vitest';
import { errorsOf, tsc, setUpTsc } from './tscHarness';

setUpTsc();

describe('the type of a := name', () => {
    test.each([
        ["'pink'", '"pink"'],
        ['2', '2'],
        ['$`c e`', 'Pattern'],
        ["['a', 'b']", 'string[]'],
        ['{ a: 1 }', '{ a: number; }'],
        ['(n: number) => n', '(n: number) => number'],
        ['JSON.parse("1") as unknown', 'unknown'],
        ["'a' as 'a' | 'b'", '"a" | "b"'],
    ])('set to %s is the type of its value', async (value, type) => {
        const [patch] = await tsc.check([`log(q := ${value})\nconst r = q`]);
        expect(await tsc.typeAt(patch, 'const r = ', 'q')).toBe(type);
    });

    test('is the one that is written', async () => {
        expect(await errorsOf("$sine(q: number := 'a')")).toEqual(['TS2322 q']);
        expect(await errorsOf('$sine(q: { b?: 1 } := { c: 2 })')).toContain(
            'TS2353 c',
        );
    });

    test.each([
        ["a module's option", "x: $noise(c := 'pink')\ny: $noise(c)"],
        ['a note', "x: $saw(n := 'c2')\ny: $saw(n)"],
        ['a list of fixed texts', "const q: ('a' | 'b')[] = [m := 'a', m]"],
        ['a value of no known type', 'const f = (x: unknown) => [y := x, y]'],
        [
            'a value of any type',
            'function g<T>(x: T): T { return [a := x, a][0] }',
        ],
        ['a list that grows', 'const l = [a := [1]]\na.push(2)'],
        ['an enum', 'enum E { A = 1, B }\nconst q: E = (a := E.A)'],
    ])('fits where %s goes', async (_, source) => {
        expect(await errorsOf(source)).toEqual([]);
    });

    test('is known in a function that runs later', async () => {
        expect(
            await errorsOf(
                'x: $saw(seq := $`c e`)\nconst f = () => { const z: number = seq; return z }',
            ),
        ).toEqual(['TS2322 z']);
    });

    test.each([
        'const z: typeof a = (a := 1)\nout: $sine(a)',
        'const z: typeof a = 2\nout: $sine(a := 1)',
        'const z: typeof a.length = ((a := [1]).length)',
        'interface Z { p: typeof a }\nconst z: Z = { p: (a := 1) }',
        'function f() { const z: typeof a = (a := 1); return z }',
    ])('is any type where a typeof is before its value: %s', async (source) => {
        expect(await errorsOf(source)).toEqual([]);
    });

    test('is that of its value though a function before it has its typeof', async () => {
        const [patch] = await tsc.check([
            'const f = (x: typeof a) => x\nout: $sine(a := 1)\nconst r = a',
        ]);
        expect(await tsc.typeAt(patch, 'const r = ', 'a')).toBe('1');
    });

    test('does not hide an error in its value', async () => {
        expect(await errorsOf('x: $saw(a := $sine(1).nope())')).toEqual([
            'TS2339 nope',
        ]);
    });
});

describe('a track', () => {
    test('of a name another track has shows an error in its value', async () => {
        expect(await errorsOf('a: $saw(1)\na: $sine(nope)')).toEqual([
            'TS2304 nope',
        ]);
    });

    test('of a name another track has leaves the first its type', async () => {
        const [patch] = await tsc.check(['a: $bus()\na: $saw(1)\nconst r = a']);
        expect(await tsc.typeAt(patch, 'const r = ', 'a')).toBe('BusTap');
    });

    test('has its type though its value has an error', async () => {
        const [patch] = await tsc.check([
            'bass: $saw(1).nope()\nconst r = bass\nbass.nope2()',
        ]);
        expect(patch.errors).toEqual(['TS2339 nope', 'TS2339 nope2']);
        expect(await tsc.typeAt(patch, 'const r = ', 'bass')).toBe('TrackTap');
    });

    test.each([
        ['$saw(1)', 'TrackTap'],
        ['$bus((mix) => mix.plate())', 'BusTap'],
        ['$group((mix) => mix.comp())', 'GroupTap'],
        ['1', 'TrackTap'],
        ['JSON.parse("1")', 'TrackTap'],
    ])('set to %s is a %s', async (value, type) => {
        const [patch] = await tsc.check([`a: ${value}\nconst r = a`]);
        expect(await tsc.typeAt(patch, 'const r = ', 'a')).toBe(type);
    });
});

describe('a patch that declares a type named', () => {
    test.each([
        'ReturnType',
        'TrackTap',
        'BusTap',
        'BusRooted',
        'Collection',
        'Track',
    ])('%s leaves its tracks their types', async (name) => {
        const patch = `type ${name} = 5\na: $saw(1)\nb: $saw(b)\nc: $bus()\na.scope()\nb.scope()`;
        expect(
            await errorsOf(
                `${patch}\nd: $saw(1).track({ sends: [c, 1] })\na.nope()`,
            ),
        ).toEqual(['TS2339 nope']);
    });
});

describe('a comment for the checker', () => {
    test('@ts-nocheck counts at the start of a patch', async () => {
        expect(
            await errorsOf(
                "// @ts-nocheck\nconst z: number = 'a'\nbass: $nope()",
            ),
        ).toEqual([]);
    });

    test.each(['@ts-ignore', '@ts-expect-error'])(
        '%s covers the statement under it',
        async (comment) => {
            expect(
                await errorsOf(
                    `// ${comment}\nbass$b: $sine(q := $nope())\nb: $group()`,
                ),
            ).toEqual([]);
        },
    );

    test('@ts-expect-error is an error over a statement that has none', async () => {
        const errors = await errorsOf(
            '// @ts-expect-error\nbass: $sine(q := 1)',
        );
        expect(errors).toEqual(['TS2578 // @ts-expect-error']);
    });
});

describe('next to a statement that does not parse', () => {
    test.each([
        'bass: $saw(1).am(',
        'bass: $saw(1).',
        'bass: $noise("pi',
        'const x = (',
        'const x = `a ${',
        'const x = $saw(/`/, ',
        'const x = $saw(/[/`]\\/`/g, ',
        'const x = $saw(1 / 2, 4 / 2, ',
        'const x = [1].map(() => { return /`/ ',
    ])('%s, the others are checked', async (broken) => {
        const [{ errors }] = await tsc.check([
            `const n: number = 1\nkick: $saw(n)\n${broken}\nlead: $sine(1).amp(kick)\nlead.nope()`,
        ]);
        expect(errors).toContain('TS2339 nope');
        expect(errors.filter((error) => /lead|kick|\bn\b/.test(error))).toEqual(
            [],
        );
    });

    test('names it declares are known', async () => {
        const [patch] = await tsc.check([
            'bass: $saw(seq := $`c e`).am(\nlead: $sine(seq).amp(bass)',
        ]);
        expect(await tsc.typeAt(patch, '.amp(', 'bass')).toBe('TrackTap');
        expect(await tsc.typeAt(patch, '$sine(', 'seq')).toBe('Pattern');
    });
});
