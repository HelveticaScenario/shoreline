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

const LAYER = 'const on = (s) => s.add($v.shape(3))';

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
        [
            'a := name',
            'a: $saw(s := $sine(b)).amp(s)\nb: $saw(t := $sine(a)).amp(t)',
        ],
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
        ['of any track, from a number', 'a: 1', 'TrackTap'],
        [
            'of any track, from a value of any type',
            'a: JSON.parse("1")',
            'TrackTap',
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

describe('a picture', () => {
    test.each([
        'pic: $v.osc(10)',
        "pic: $v.video('/clips/loop.mp4')",
        'pic: $v.scopeXY($sine(1))',
        'const x = $v.osc(1)\npic: x.add(0.5).hue(0.1)',
        'let x = $v.osc(1)\npic: x as VideoSignal',
        'const f = (s: VideoSignal) => s.r\npic: $v.osc(1).pipe(f)',
        'pic: [1, 2].reduce((all, n) => all.add($v.osc(n)), $v.solid())',
        'pic: $v.osc(1).track()',
        'pic: $v.osc(1).track({ opacity: 0.5, blend: "add", x: $sine(1) })',
        'const o = { zoom: $slider("Zoom", 1, 0, 4) }\npic: $v.osc(1).track(o)',
        'const x = $v.osc(1).track({ hue: 0.1 })\npic: x',
        'const mk = (): VideoTrack => $v.osc(1).track()\npic: mk()',
        'let x = $v.osc(1).track()\npic: x as VideoTrack',
        'pic: $v.group()',
        'pic: $v.group((mix) => mix.bloom()).track({ blend: "add" })',
        'pic: true ? $v.group() : $v.osc(5)',
        'let g = $v.group()\npic: g as VideoGroup',
    ])('is a track, whose name is a picture: %j', async (source) => {
        expect(await errorsOf(source)).toEqual([]);
        expect(await trackType(source, 'pic')).toBe('VideoTrackTap');
    });

    test('has the type of the lib, whatever the patch declares', async () => {
        const source = 'interface VideoSignal { mine: 1 }\npic: $v.osc(10)';
        expect(await errorsOf(`${source}\npic.hue(0.1)`)).toEqual([]);
    });

    test.each([
        ['another', 'back: $v.osc(1)\npic: back.hue(0.1).add(back)'],
        ['one on a lower line', 'pic: back.r\nback: $v.osc(1)'],
        ['one through several', 'pic: b\nb: a.add(1)\na: $v.osc(1)'],
        ['one through a const', 'const x = back\npic: x\nback: $v.osc(1)'],
        ['one through a function', `${LAYER}\npic: on(a)\na: $v.osc(1)`],
        [
            'one that its own sound drives',
            'pic: $v.osc(a)\na: b.toCV()\nb: pic',
        ],
        ['itself', 'pic: pic.add($v.shape(0.1))'],
        ['itself behind a type', 'pic: pic as VideoTrackTap'],
        ['one that reads it', 'pic: b.frameDelay(3)\nb: $v.osc(1).add(pic)'],
        ['two that read it', 'pic: a\na: b.scale(2)\nb: pic.hue(0.1)'],
    ])('that reads %s is one: %j', async (_, source) => {
        expect(await errorsOf(source)).toEqual([]);
        expect(await trackType(source, 'pic')).toBe('VideoTrackTap');
    });

    test('has no sound of a file, which its value may', async () => {
        expect(
            await errorsOf(
                "pic: $v.video('/a.mp4')\nlead: pic.audio\nat: pic._playhead",
            ),
        ).toEqual(['TS2339 audio', 'TS2339 _playhead']);
    });

    test('is no signal, nor a picture to chain on, with its options', async () => {
        expect(
            await errorsOf(
                'const x = $v.osc(1).track()\nlead: [$saw(1), x]\npic: $v.osc(1).add(x)\ntop: x.hue(0.1)',
            ),
        ).toEqual(['TS2322 x', 'TS2345 x', 'TS2339 hue']);
    });

    test('is not what a group is, until a track shows it', async () => {
        expect(
            await errorsOf(
                'const g = $v.group()\nlead: [$saw(1), g]\npic: $v.osc(1).add(g)\ntop: g.hue(0.1)\nshapes: g\necho: shapes.hue(0.1)',
            ),
        ).toEqual(['TS2322 g', 'TS2345 g', 'TS2339 hue']);
    });

    test('is no signal', async () => {
        expect(
            await errorsOf('pic: $v.osc(10)\nlead: $saw(1).amp(pic)'),
        ).toEqual(['TS2769 pic']);
    });

    test('is wanted of a track that is written as one', async () => {
        expect(
            await errorsOf('let s = $saw(1)\npic: s.add($v.osc(1))'),
        ).toEqual(['TS2345 s.add($v.osc(1))', 'TS2769 $v.osc(1)']);
    });
});

describe('a bus or group held or returned', () => {
    test.each([
        ['const v = $bus()\nverb: v', 'verb', 'BusTap'],
        ['function mk() { return $group() }\ndrums: mk()', 'drums', 'GroupTap'],
        ['const mk = () => $bus()\nverb: mk()', 'verb', 'BusTap'],
        ['verb: true ? $bus() : $bus()', 'verb', 'BusTap'],
        ['const v = $bus()\nverb: v.track({ gain: 1 })', 'verb', 'BusTap'],
        ['const id = <T,>(x: T) => x\nverb: id($bus())', 'verb', 'BusTap'],
    ])('is a bus or group track: %j', async (source, name, type) => {
        expect(await errorsOf(source)).toEqual([]);
        expect(await trackType(source, name)).toBe(type);
    });

    test.each([
        ['let v = $bus()\nverb: v', 'v'],
        ['verb: true ? $bus() : $saw(1)', 'true ? $bus() : $saw(1)'],
        ['verb: true ? $bus() : $group()', 'true ? $bus() : $group()'],
        [
            'const id = <T,>(x: T) => x\nverb: [id][0]($bus())',
            '[id][0]($bus())',
        ],
        ['let v = $v.osc()\npic: v', 'v'],
        ['let v = $v.osc().track()\npic: v', 'v'],
        ['pic: true ? $v.osc() : $saw(1)', 'true ? $v.osc() : $saw(1)'],
        ['const pics = [$v.osc()]\npic: pics[0]', 'pics[0]'],
        ['let g = $v.group()\npic: g', 'g'],
        ['pic: true ? $v.group() : $saw(1)', 'true ? $v.group() : $saw(1)'],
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
