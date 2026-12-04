import { describe, expect, test } from 'vitest';
import { errorsOf, setUpTsc, tsc } from './tscHarness';

setUpTsc();

/** The type a user sees for the track `name` of a patch. */
async function trackType(source: string, name = 'a'): Promise<string> {
    const [patch] = await tsc.check([`${source}\nconst read = ${name}`]);
    return tsc.typeAt(patch, 'const read = ', name);
}

/** A function whose return type the checker works out from its body. */
const VOICE = 'function voice(x) { return $saw(1).amp(x) }';
const TYPED_VOICE = 'function voice(x): Collection { return $saw(1).amp(x) }';

describe('tracks that read each other', () => {
    test.each([
        ['a track that reads itself', 'a: $saw(1).amp(a)'],
        ['two tracks', 'a: $saw(1).amp(b)\nb: $saw(2).amp(a)'],
        [
            'a group fed by a track that it sidechains',
            'a$sc: $saw(1)\nsc: $group((mix) => mix.comp({ sidechain: a }))',
        ],
        [
            'a group that reads a track in it that reads the group',
            'sc: $group((mix) => mix.amp(a))\na$sc: $saw(1).amp(sc)',
        ],
        [
            'a bus and the track that sends to it',
            'verb: $bus((mix) => mix.plate().amp(a))\na: $saw(1).track({ sends: [verb, 2] })',
        ],
        ['a const', 'const d = $saw(1).amp(a)\na: d'],
        ['functions', `${VOICE}\na: voice(b)\nb: voice(a)`],
        ['lists', 'a: [b][0]\nb: [a][0]'],
        ['a := name', 'a: $saw(s := $sine(b)).amp(s)\nb: $saw(s)'],
        [
            'functions with a written return type',
            `${TYPED_VOICE}\na: voice(b)\nb: voice(a)`,
        ],
        [
            'functions with a written return type, through a delay',
            `${TYPED_VOICE}\na: voice(b).delay(0.3)\nb: voice(a).delay(0.2)`,
        ],
        ['a module chain with a delay', 'a: $saw(1).amp(a).delay(0.3)'],
        [
            'module chains with delays',
            'a: $saw(1).delay(0.3).amp(b)\nb: $saw(2).delay(0.2).amp(a)',
        ],
        [
            'a typed function of a namespace',
            `namespace N { export ${TYPED_VOICE} }\na: N.voice(b)\nb: N.voice(a)`,
        ],
        [
            'a typed method of an object',
            'const N = { voice(x): Collection { return $saw(1).amp(x) } }\na: N.voice(b)\nb: N.voice(a)',
        ],
        [
            'a const naming a typed function',
            `${TYPED_VOICE}\nconst v = voice\na: v(b)\nb: v(a)`,
        ],
        ['chains from each other', 'a: b.delay(0.3)\nb: a.delay(0.2)'],
        ['names of each other', 'a: b\nb: a'],
        ['a chain from its own name', 'a: a.delay(0.3)'],
        [
            'a const holding a chain from a track',
            'const x = b.delay(1)\na: x\nb: a.delay(1)',
        ],
        [
            'chains from each other behind a type',
            'a: b.delay(0.3) as Collection\nb: a.delay(0.2) as Collection',
        ],
        [
            'a const with a written type',
            'const v: Collection = [b][0]\na: v.amp(b)\nb: [a][0].amp(a)',
        ],
    ])(
        '%s hide no wrong name, and are no error themselves',
        async (_, source) => {
            expect(await errorsOf(`${source}\na.nope()`)).toEqual([
                'TS2339 nope',
            ]);
        },
    );
});

describe('a track has the type', () => {
    test.each([
        ['of any track, from a module', 'a: $saw(1).amp(a)', 'TrackTap'],
        [
            'of a bus, from $bus',
            'a: $bus((mix) => mix.plate().amp(a))',
            'BusTap',
        ],
        [
            'of a group, from $group',
            'a: $group((mix) => mix.comp({ sidechain: a }))',
            'GroupTap',
        ],
        [
            'of a bus, from a bus track',
            'a: $bus((mix) => mix.amp(a)).track({ gain: 1 })',
            'BusTap',
        ],
        [
            'of a group, from a group track',
            'a: $group().track({ gain: 1 })',
            'GroupTap',
        ],
        [
            'of a bus, from $bus under a type',
            'a: $bus() satisfies Bus',
            'BusTap',
        ],
        [
            'of a group, from a group track under a type',
            'a: ($group() as Group).track({ gain: 1 })!',
            'GroupTap',
        ],
        ['of a bus, from a const', 'const d = $bus()\na: d', 'BusTap'],
        [
            'of a bus, from a function',
            'function mk(): Bus { return $bus() }\na: mk()',
            'BusTap',
        ],
        [
            'of any track, from a $bus that is not the global',
            'const $bus = (x?: unknown) => $saw(1)\na: $bus()',
            'TrackTap',
        ],
    ])('%s', async (_, source, type) => {
        expect(await trackType(source)).toBe(type);
    });

    test('of a bus, where a send needs one', async () => {
        expect(
            await errorsOf(
                'a: $saw(1).track({ sends: [verb, 1] })\nverb: $bus((mix) => mix.amp(a))',
            ),
        ).toEqual([]);
        expect(
            await errorsOf(
                'a: $saw(1).track({ sends: [verb, 1] })\nverb: $saw(1).amp(a)',
            ),
        ).toEqual(['TS2741 verb']);
    });
});

describe('a bus or group held or returned', () => {
    test.each([
        ['const v = $bus()\nverb: v', 'verb', 'BusTap'],
        ['const v = $bus().track({ gain: 1 })\nverb: v', 'verb', 'BusTap'],
        ['function mk() { return $group() }\ndrums: mk()', 'drums', 'GroupTap'],
        ['const mk = () => $bus()\nverb: mk()', 'verb', 'BusTap'],
        ['verb: true ? $bus() : $bus()', 'verb', 'BusTap'],
        ['const v = $bus()\nverb: v.track({ gain: 1 })', 'verb', 'BusTap'],
    ])('is a bus or group track: %j', async (source, name, type) => {
        expect(await errorsOf(source)).toEqual([]);
        expect(await trackType(source, name)).toBe(type);
    });

    test.each([
        ['let v = $bus()\nverb: v', 'v'],
        ['verb: true ? $bus() : $saw(1)', 'true ? $bus() : $saw(1)'],
        ['verb: true ? $bus() : $group()', 'true ? $bus() : $group()'],
        ['const id = <T,>(x: T) => x\nverb: id($bus())', 'id($bus())'],
    ])('is an error where the patch cannot tell: %j', async (source, value) => {
        expect(await errorsOf(source)).toEqual([`TS2345 ${value}`]);
    });

    test('a function that gives itself ends the search', async () => {
        expect(
            await errorsOf('function mk() { return mk() }\nlead: mk()'),
        ).toEqual([]);
    });

    test('is a signal where $bus is not the global', async () => {
        expect(
            await errorsOf(
                'const $bus = (x?: unknown) => $saw(1)\nverb: $bus()\nlead: $sine(1).amp(verb)',
            ),
        ).toEqual([]);
    });
});

/**
 * To tell whether the code after a call in a list runs, the checker reads the
 * type of what is called.
 */
describe('a list that calls tracks made by functions', () => {
    test.each([
        'a.scope(), b.scope(), a.scope()',
        'const z = (a.scope(), a.scope())',
        'w ? (q := 1, a.scope()) : 2',
        'for (let i = 0; i < 1; i++, a.scope()) {}',
    ])('has no type errors: %j', async (statement) => {
        expect(
            await errorsOf(
                `${VOICE}\nconst w = $sine(1)\na: voice(b)\n${statement}\nb: voice(w)`,
            ),
        ).toEqual([]);
    });

    test('still shows a wrong name', async () => {
        expect(
            await errorsOf(
                `${VOICE}\na: voice(b)\na.nope(), b.nope()\nb: voice(1)`,
            ),
        ).toEqual(['TS2339 nope', 'TS2339 nope']);
    });

    test('keeps what a function with a written type tells the checker', async () => {
        expect(
            await errorsOf(
                'function ok(x: unknown): asserts x is number {}\nlet v: unknown = 1\nok(v), 1\nconst n: number = v',
            ),
        ).toEqual([]);
    });
});
