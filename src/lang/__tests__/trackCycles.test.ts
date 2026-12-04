import { describe, expect, test } from 'vitest';
import { errorsOf, setUpTsc, tsc } from './tscHarness';

setUpTsc();

/** The type a user sees for the track `name` of a patch. */
async function trackType(source: string, name = 'a'): Promise<string> {
    const [patch] = await tsc.check([`${source}\nconst read = ${name}`]);
    return tsc.typeAt(patch, 'const read = ', name);
}

/** Patches whose tracks read each other around a cycle. */
const CYCLES: [string, string][] = [
    ['a track that reads itself', 'a: $saw(1).amp(a)'],
    [
        'a group fed by a track that it sidechains',
        'a$sc: $saw(1)\nsc: $group().comp({ sidechain: a })',
    ],
    ['two tracks', 'a: $saw(1).amp(b)\nb: $saw(2).amp(a)'],
    [
        'a bus and the track that sends to it',
        'verb: $bus().plate().amp(a)\na: $saw(1).track({ sends: [verb, 2] })',
    ],
    ['three tracks', 'a: $saw(1).amp(b)\nb: $sine(c)\nc: $pulse(2).amp(a)'],
    [
        'a group that reads a track in it that reads the group',
        'sc: $group().amp(a)\na$sc: $saw(1).amp(sc)',
    ],
    ['a const', 'const d = $saw(1).amp(a)\na: d'],
    ['a property of a const', 'const d = { k: $saw(1).amp(a) }\na: d.k'],
    ['a variable set later', 'let x\nx = $saw(1).amp(a)\na: x'],
    ['a function', 'function v(x) { return $saw(1).amp(a) }\na: v(1)'],
    ['an arrow function', 'const v = (x) => $saw(x).amp(a)\na: v(1)'],
    [
        'a const inside a function',
        'function mk() { const d = { k: $bus() }; return d.k.amp(a) }\na: mk()',
    ],
    ['a := name', 'a: $saw(s := $sine(b)).amp(s)\nb: $saw(s)'],
    ['a := name of its own', 'a: $saw(s := $sine(a)).amp(s)'],
    [
        'a const, a function and a := name',
        'const d = v(1)\nfunction v(x) { return $saw(s) }\na: $sine(s := $saw(a)).amp(d)',
    ],
    ['a track that is only another', 'a: b\nb: a'],
    ['a list that is added to', 'const x = []\nx.push(a)\na: $mix(x)'],
    ['a list that is added to first', 'const x = []\nx.unshift(a)\na: $mix(x)'],
    [
        'a list that a loop adds to',
        'const x = []\nfor (const i of [1, 2]) x.push($saw(i).amp(a))\na: $mix(x)',
    ],
    [
        'a list that a function adds to',
        'const x = []\nfunction add(v) { x.push(v) }\nadd(a)\na: $mix(x)',
    ],
    ['an item of a list', 'const x = []\nx[0] = a\na: $mix(x)'],
    ['a variable a loop sets', 'let x\nfor (x of [a]) {}\na: $saw(x)'],
    ['a name a loop declares', 'let x\nfor (const v of [a]) x = v\na: $saw(x)'],
    ['a name in a block', 'let x;\n{ const t = a; x = t }\na: $saw(x)'],
    ['an argument', 'let x;\n[a].forEach((v) => { x = v })\na: $saw(x)'],
    ['a value taken apart', 'let x;\n[x] = [a]\na: $saw(x)'],
    ['a default', 'let x;\n({ k: x = a } = { k: $saw(1) })\na: $saw(x)'],
    [
        'a comparison',
        'let x: Collection | 1 = $saw(1)\nif (x === b) x = 1\na: $saw(x)\nb: $sine(a)',
    ],
    ['a type', 'type T = typeof a\nlet d: T = $saw(1) as any\na: $saw(d)'],
];

describe('a cycle through', () => {
    test.each(CYCLES)(
        '%s hides no wrong name, and is no error itself',
        async (_, source) => {
            expect(await errorsOf(`${source}\na.nope()`)).toEqual([
                'TS2339 nope',
            ]);
        },
    );
});

/**
 * A value that starts from `[$bus()][0]` is a bus to the checker, and any track
 * to Shoreline, which names the type of a track in a cycle itself.
 */
describe('a track outside every cycle has the type of its value', () => {
    test.each([
        ['beside one in a cycle', 'b: $saw(1).amp(b)\na: [$bus()][0].amp(b)'],
        [
            'where a local name is the name of the track',
            'a: [$bus()][0].amp([1].map((a) => a)[0])',
        ],
        [
            'where a property has the name of the track',
            'a: [$bus()][0].amp({ a: 1 }.a)',
        ],
        [
            'where its group reads another track',
            'kick: $saw(1)\nsc: $group().comp({ sidechain: kick })\na$sc: [$bus()][0]',
        ],
        ['where it reads its group', 'a$sc: [$bus()][0].amp(sc)\nsc: $group()'],
    ])('%s', async (_, source) => {
        expect(await trackType(source)).toBe('BusTap');
    });
});

describe('a track in a cycle has the type', () => {
    test.each([
        ['of any track, from a module', 'a: $saw(1).amp(a)', 'TrackTap'],
        ['of a bus, from $bus', 'a: $bus().plate().amp(a)', 'BusTap'],
        [
            'of a group, from $group',
            'a: $group().comp({ sidechain: a })',
            'GroupTap',
        ],
        [
            'of a bus, through a const',
            'const d = $bus()\na: d.amp(a)',
            'BusTap',
        ],
        [
            'of a bus, through a := name',
            'b: $mix(d := $bus())\na: d.amp(a)',
            'BusTap',
        ],
        [
            'of any track, from a name of the patch',
            'function $bus2() { return 1 }\na: $bus2().amp(a)',
            'TrackTap',
        ],
        [
            'a function outside the cycle returns',
            'function mk() { return $bus() }\na: mk().amp(a)',
            'BusTap',
        ],
        [
            'of what a function in the cycle returns',
            'function mk() { return $bus().amp(a) }\na: mk()',
            'BusTap',
        ],
        [
            'of a bus, from either side of a choice',
            'a: (x ? $bus() : $bus()).amp(a)',
            'BusTap',
        ],
        [
            'of a bus, from either side of an or',
            'a: ($bus() || $bus()).amp(a)',
            'BusTap',
        ],
        [
            'of any track, from a choice of two kinds',
            'a: (x ? $bus() : $group()).amp(a)',
            'TrackTap',
        ],
        [
            'of what a property of a name outside the cycle is',
            'const d = { k: $bus() }\na: d.k.amp(a)',
            'BusTap',
        ],
        [
            'of any track, where a function returns two kinds',
            'function mk(x) { if (x) return $bus().amp(a); return $group() }\na: mk(1)',
            'TrackTap',
        ],
        ['of any track, from itself', 'a: a.amp(1)', 'TrackTap'],
        [
            'of any track, from consts that are each other',
            'const d = e.amp(1)\nconst e = d.amp(a)\na: d',
            'TrackTap',
        ],
        [
            'of any track, from a part of what a function in the cycle returns',
            'function mk() { return $bus().amp(a) }\na: mk()._left',
            'TrackTap',
        ],
        [
            'of a bus, behind a type and a !',
            'a: ($bus()!.amp(a) as BusRooted)',
            'BusTap',
        ],
    ])('%s', async (_, source, type) => {
        expect(await trackType(source)).toBe(type);
    });

    test.each([
        'const buses = { v: $bus() }\nverb: buses.v.plate().amp(lead)',
        'const { v } = { v: $bus() }\nverb: v.amp(lead)',
        'verb: (true ? $bus() : $bus()).amp(lead)',
        'verb: [$bus()][0].amp(lead)',
        'const mk = () => ({ b: $bus() })\nverb: mk().b.amp(lead)',
        'let b = $bus()\nb = $bus()\nverb: b.amp(lead)',
    ])('of a bus, where its value is one: %s', async (verb) => {
        const voices = 'const voices = { a: $saw(1) }';
        for (const lead of ['$saw(1)', 'voices.a']) {
            expect(
                await errorsOf(
                    `${voices}\n${verb}\nlead: ${lead}.track({ sends: [verb, 1] })`,
                ),
            ).toEqual([]);
        }
    });

    test('of a bus, where a send needs one', async () => {
        expect(
            await errorsOf(
                'a: $saw(1).track({ sends: [verb, 1] })\nverb: voice(1)\nfunction voice(x) { return $bus().amp(a) }',
            ),
        ).toEqual([]);
        expect(
            await errorsOf(
                'a: $saw(1).track({ sends: [verb, 1] })\nverb: $saw(1).amp(a)',
            ),
        ).toEqual(['TS2741 verb']);
    });
});

/**
 * To tell whether the statements after a call run, the checker reads the type
 * of what is called.
 */
describe('a statement that calls a track or a function', () => {
    test.each([
        'const w = $sine(1)\na: $saw(1).amp(b)\na.scope()\nb: $saw(w)',
        '$sine(w := 1)\na: $saw(1).amp(b)\na.scope()\nb: $saw(w)',
        'const w = $sine(1)\na: $saw(1).amp(b)\na.amp(1).scope()\nb: $saw(w)',
        'a: $saw(1).amp(b)\nb: $saw(2)\na.amp(q := 3)\n$sine(q)',
        'const w = $sine(1)\nfunction foo(x) { return kick.amp(x) }\nfoo(1)\nkick: $saw(w)',
        'for (const v of [1, 2]) { a.scope() }\nconst w = 1\na: $saw(w)',
        'const w = $sine(1)\na: $saw(1).amp(b)\na.scope(), b.scope(), a.scope()\nb: $saw(w)',
        'const w = $sine(1)\na: $saw(1).amp(b)\nconst z = (a.scope(), a.scope())\nb: $saw(w)',
        'const w = $sine(1)\na: $saw(1).amp(b)\nw ? (q := 1, a.scope()) : 2\nb: $saw(w)',
        'const w = $sine(1)\na: $saw(1).amp(b)\nfor (let i = 0; i < 1; i++, a.scope()) {}\nb: $saw(w)',
    ])('has no type errors: %j', async (source) => {
        expect(await errorsOf(source)).toEqual([]);
    });

    test('keeps what a function with a written type tells the checker', async () => {
        expect(
            await errorsOf(
                'function ok(x: unknown): asserts x is number {}\nlet v: unknown = 1\nok(v)\nconst n: number = v',
            ),
        ).toEqual([]);
    });

    test('still shows a wrong name', async () => {
        expect(
            await errorsOf('a: $saw(1).amp(b)\na.nope()\nb: $saw(1)\nb.nope()'),
        ).toEqual(['TS2339 nope', 'TS2339 nope']);
    });
});
