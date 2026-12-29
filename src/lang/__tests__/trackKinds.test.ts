import { getReservedMemberNames } from '@modular/core';
import { describe, expect, test } from 'vitest';
import {
    buildPatchDocumentTree,
    buildScopes,
    isPictureGroup,
    isTrackStatement,
    lowerSlotsForRuntime,
    parseShoreline,
    trackKindOf,
} from '@shoreline/lang';
import schemas from '../../../crates/modular/schemas.json';
import { VIDEO_CHAIN } from '../../shared/dsl/videoDocs';
import { pictureMethod } from '../videoNames';
import { DOC_EXAMPLES } from './docExamples';
import { seededRandom } from './randomPatch';

/** The kind of each track of `source`, by name. */
function kindsIn(source: string) {
    const { program } = parseShoreline(source, { cache: false });
    const scopes = buildScopes(program);
    return Object.fromEntries(
        program.body
            .filter(isTrackStatement)
            .map(({ body, name }) => [name.value, trackKindOf(body, scopes)]),
    );
}

/** The kind of the track `x` of `lines`. */
const kindOf = (...lines: string[]) => kindsIn(lines.join('\n')).x;

describe('a track is a picture when its value is', () => {
    test.each([
        // Made by $v.
        ['$v.osc(10, $v.time)'],
        ['$v.time'],
        ['$v.time.osc(2)'],
        ["$v.video('/clips/loop.mp4')"],
        ['$v.scopeXY($sine(1))'],
        ['$v.fromAudio($saw(1), $v.ramp())'],
        ['$v.osc(1).preview()'],
        // A part of one, or its track.
        ['$v.osc(1).hsv().r'],
        ['$v.osc(1).track()'],
        ['p.track({ opacity: 0.5 })', 'const p = $v.osc(1)'],
        ['$v.osc(1).track({ opacity: $saw(1), blend: `add` })'],
        ['p', 'const p = $v.osc(1).track({ x: 1 })'],
        ['mk() as VideoTrack', 'let mk = () => $v.osc(1).track()'],
        // A method only pictures have.
        ['pics[0].hue(0.1)', 'const pics = [$v.osc(1)]'],
        ['kit.sky.kaleid(5)', 'const kit = { sky: $v.osc(1) }'],
        // A method that sound has too, on or with one.
        ['$v.osc(1).add(0.5)'],
        ['unknown.mix($v.osc(1), 0.3)', 'let unknown = $v.noise(3)'],
        ['$v.osc(1).kaleid(5).wet(0.5)'],
        ['$v.osc(1).pipeMix((s) => s.invert(), 0.2)'],
        // What a function gives.
        ['$v.osc(1).pipe((s) => s.rotate(0.1))'],
        ['$saw(1).pipe((s) => $v.fromAudio(s))'],
        ['$input.pipe((s) => $v.fromAudio(s))'],
        ['$v.osc(1).pipe(f)', 'const f = (s) => s.add(1).r'],
        ['[1, 2].reduce((all, n) => all.add(n), $v.solid())'],
        ['mk()', 'function mk() { return $v.osc(1) }'],
        ['mk(2)', 'const mk = (n) => { const o = $v.osc(n); return o.add(1) }'],
        ['id($v.osc(1))', 'const id = (s) => s'],
        [
            'twice($v.osc(1))',
            'const twice = (s) => half(s).add(half(s))',
            'const half = (s) => s.scale(0.5)',
        ],
        ['either(1)', 'const either = (n, s = $v.osc(n)) => s.add(1)'],
        [
            'outer($v.osc(1))',
            'const outer = (s) => { const inner = (n) => s.add(n); return inner(1) }',
        ],
        ['(() => $v.osc(1))()'],
        // However it ends.
        ['true ? $v.osc(1) : $v.noise(2)'],
        ['pic ?? $v.osc(1)', 'const pic = $v.noise(1)'],
        ['a.add(b)', 'const a = $v.osc(1)', 'const b = 1'],
        ['(y := $v.osc(1)).add(y)'],
        // A name that the patch gives something else too.
        ['$v.osc(1).color(1)', 'const kit = { color: (n) => $saw(n) }'],
        [
            '$v.osc(1).add($v.noise(1)).key(2)',
            'class K { add(p) { return $saw(p) } key(n) { return $saw(n) } }',
        ],
        [
            'loop(3).color(1)',
            'const kit = { color: (n) => $saw(n) }',
            'const loop = (n) => n > 0 ? loop(n - 1).color(1) : $v.osc(1)',
        ],
        // A setting is no method, whatever it is called.
        [
            'pics[0].hue(0.1)',
            'const pics = [$v.osc(1)]',
            'const o = { hue: 1 }',
        ],
        [
            'pics[0].blur(1)',
            'const pics = [$v.osc(1)]',
            'const o = { blur: $sine(1).range(0, 1), read: `a`, mix: [1] }',
        ],
        // Under a type.
        ['$v.osc(1)! as any'],
        ['v as VideoSignal', 'let v = $v.osc(1)'],
        ['(v satisfies VideoFile).add(1)', 'let v = $v.osc(1)'],
        ['v.add(1)', 'let v: VideoSignal = $v.osc(1)'],
        [
            'mk().add(1)',
            'const pics = []',
            'const mk = (): VideoSignal => pics[0]',
        ],
        [
            'add(pics[0])',
            'const pics = [$v.osc(1)]',
            'const add = (s: VideoSignal) => s.add(1)',
        ],
        // The name of a track that is a picture.
        ['back', 'back: $v.osc(1)'],
        ['back.r.track()', 'back: $v.osc(1)'],
        ['pics[0].mix(back, 0.5)', 'const pics = [1]', 'back: $v.osc(1)'],
        ['b', 'const b = back.scale(2)', 'back: $v.osc(1)'],
        ['(b := back).add(b)', 'back: $v.osc(1)'],
        ['id(back)', 'const id = (s) => s', 'S_back: $v.osc(1)'],
        ['front', 'front: back.add(1)', 'back: $v.osc(1)'],
        ['v as VideoTrackTap', 'back: $v.osc(1)', 'let v = back'],
        // Tracks that lead to each other, and that something makes a picture.
        ['x.add($v.osc(1))'],
        ['x.hue(0.1)'],
        ['x as VideoSignal'],
        ['x as VideoTrack'],
        ['back', 'back: x.scale(2).add($v.osc(1))'],
        ['back.frameDelay(3)', 'back: $v.osc(1).add(x)'],
        ['back', 'back: front.scale(2)', 'front: true ? x : $v.osc(1)'],
        ['back', 'const v: VideoSignal = x', 'back: v'],
        // A setting that holds a track is no method.
        ['x.blend(back)', 'back: $v.osc(1)', 'const o = { blend: back }'],
        // A picture given to something that cannot be told.
        ['s.add(back)', 'let s = $saw(1)', 'back: $v.osc(1)'],
        ['osc(1).add(back)', 'const osc = $v.osc', 'back: $v.osc(1)'],
        ['mk().at(0).add(back)', 'const mk = () => [1]', 'back: $v.osc(1)'],
        // Through itself.
        [
            'loop(3)',
            'const loop = (n) => n > 0 ? loop(n - 1).add(1) : $v.osc(1)',
        ],
        [
            'ping(3)',
            'const ping = (n) => n > 0 ? pong(n - 1) : $v.osc(1)',
            'const pong = (n) => ping(n - 1).scale(2)',
        ],
    ])('%s %s', (value, ...before) => {
        expect(kindOf(...before.filter(Boolean), `x: ${value}`)).toBe('video');
    });
});

describe('a track is a group of pictures when its value is', () => {
    /** Whether the track `x` of `lines` is a group of pictures. */
    const isGroup = (lines: readonly string[]) => {
        const { program } = parseShoreline(lines.join('\n'), { cache: false });
        const track = program.body.filter(isTrackStatement).at(-1)!;
        return isPictureGroup(track.body, buildScopes(program));
    };

    test.each([
        ['$v.group()'],
        ['$v.group((mix) => mix.bloom())'],
        ['$v.group().track({ opacity: 0.5 })'],
        ['g', 'const g = $v.group()'],
        ['g.track()', 'const g = $v.group()'],
        ['mk()', 'const mk = () => $v.group()'],
        ['true ? $v.group() : $v.group()'],
        ['g as VideoGroup', 'let g = $v.group()'],
        ['mk()', 'const mk = (): VideoTrack => $v.group().track()'],
        // Its own mistake is the only one.
        ['$v.group().hue(0.2)'],
        ['$v.group().tr'],
        ['$v.group().toCV()'],
    ])('%s %s', (value, ...before) => {
        const lines = [...before, `x: ${value}`];
        expect(isGroup(lines)).toBe(true);
        expect(kindOf(...lines)).toBe('video');
    });

    test.each([
        ['$v.osc(1)'],
        ['shapes', 'shapes: $v.group()'],
        ['p as VideoTrack', 'const p = $v.osc(1).track()'],
        // Either, which the run tells.
        ['true ? $v.group() : $v.osc(5)'],
        ['t as VideoTrack', 'let t = $v.group().track()'],
        ['$v.gro()'],
    ])('it is a picture, but not surely a group: %s %s', (value, ...before) => {
        const lines = [...before, `x: ${value}`];
        expect(isGroup(lines)).toBe(false);
        expect(kindOf(...lines)).toBe('video');
    });

    test('not a type that the patch calls VideoGroup', () => {
        const lines = ['interface VideoGroup {}', 'let g = 1'];
        expect(isGroup([...lines, 'x: g as VideoGroup'])).toBe(false);
        expect(kindOf(...lines, 'x: g as VideoGroup')).toBeNull();
    });
});

describe('a track is not known to be a picture when its value is', () => {
    test.each([
        ['$saw(1)'],
        ['$saw(1).add($sine(2)).scale(1)'],
        ['$saw(1).track({ gain: $v.osc(1).toCV() })'],
        // The sound of a picture.
        ['$v.osc(1).toCV()'],
        ['$v.toCV($v.osc(1))'],
        ["$v.video('/clips/loop.mp4').audio"],
        ["$v.video('/clips/loop.mp4')._playhead"],
        // A sound that only takes one.
        ['$saw($v.osc(1))'],
        ['[$v.osc(1)]'],
        ['$v.osc(1).pipe((s, n) => s.add(n), [1, 2])'],
        // A sound that is given one.
        ["$saw('c2').add($v.osc(1))"],
        ['$saw(1).lpf(2).add(back)', 'back: $v.osc(1)'],
        ['$saw(1).pipe((s) => s.add($v.osc(1)))'],
        ['$saw(1)._gate.add($v.osc(1))'],
        ['$`0 2`.add($v.osc(1))'],
        ['$input.scale($v.osc(1))'],
        ['$mi.chorus($saw(1)).mix($v.osc(1))'],
        ['$v.osc(1).toCV().range($v.osc(1), 1)'],
        ['d.add(back)', 'const d = $saw(1)', 'back: $v.osc(1)'],
        ['kick.add(back)', 'kick: $saw(1)', 'back: $v.osc(1)'],
        ['kick', 'kick: $saw(1).mix(back, 1)', 'back: $v.osc(1)'],
        ['verb.add(back)', 'verb: $bus()', 'back: $v.osc(1)'],
        ['kick.add($v.osc(1))', 'kick: true ? x : $saw(1)'],
        // Not always one.
        ['v', 'let v = $v.osc(1)'],
        ['true ? $v.osc(1) : $saw(1)'],
        [
            'mk(1)',
            'function mk(n) { if (n) { return $v.osc(1) } return $saw(1) }',
        ],
        ['id($saw(1))', 'const id = (s) => s'],
        // Names that mean something else here.
        ['$v.osc(1)', 'const $v = { osc: (n) => $saw(n) }'],
        ['kit.osc(1)', 'const kit = { osc: (n) => $saw(n) }'],
        ['new Kit().osc(1)', 'class Kit { osc(n) { return $saw(n) } }'],
        ['Kit.osc(1)', 'class Kit { static osc(n) { return $saw(n) } }'],
        [
            'kit.drums.blend(1)',
            'const kit = { drums: { blend: (n) => $saw(n) } }',
        ],
        [
            'v.layer(1)',
            'const mk = () => ({ layer: mono })',
            'const v = mk()',
            'function mono(n) { return $saw(n) }',
        ],
        ['kits[0].key(1)', 'const kits = [{ key: (n) => $saw(n) }]'],
        [
            'play({ color(n) { return $saw(n) } })',
            'const play = (kit) => kit.color(1)',
        ],
        ['kit.color(1)', 'let kit = { "color": (n) => $saw(n) }'],
        ['kit.color(1)', 'let kit = {}', 'kit.color = (n) => $saw(n)'],
        ['kit.color(1)', 'let kit = { color: $saw }'],
        ['kit.color(1)', 'let kit = { color: bind($saw) }'],
        ['a.color(1)', 'const { a } = { a: { color: (n) => $saw(n) } }'],
        [
            'k.color(1)',
            'class K { color(n) { return $saw(n) } }',
            'let k = new K()',
        ],
        ['k.color(1)', 'class K { color = (n) => $saw(n) }', 'let k = new K()'],
        [
            'k.color(1)',
            'class K { constructor(public color) {} }',
            'let k = new K((n) => $saw(n))',
        ],
        [
            'k.color(1)',
            'namespace K { export function color(n) { return $saw(n) } }',
            'let k = K',
        ],
        ['kit.key(1)', 'const kit = Object.freeze({ key: (n) => $saw(n) })'],
        ['kit.add($v.osc(1))', 'let kit = { add: (p) => $saw(p.toCV()) }'],
        ['Math.max(1, 2)'],
        ['$`0 2`.trans.out($`0 1`)'],
        ['$`0 2`.shift.out($`0 1`)'],
        ['v as VideoSignal', 'interface VideoSignal {}', 'let v = $saw(1)'],
        // Never ends.
        ['loop()', 'const loop = () => loop()'],
        ['a', 'const a = b.add(1)', 'const b = a.add(1)'],
        // The name of a track that is no picture, or a sound made from one.
        ['back', 'back: $saw(1)'],
        ['back', 'back: $v.osc(1).toCV()'],
        ['back.toCV()', 'back: $v.osc(1)'],
        ['$saw(back)', 'back: $v.osc(1)'],
        ['true ? back : $saw(1)', 'back: $v.osc(1)'],
        ['((back) => back)($saw(1))', 'back: $v.osc(1)'],
        // A bus's or a group's name is its sound.
        ['verb', 'verb: $bus()'],
        ['drums.track()', 'drums: $group()'],
        // Tracks that lead only to each other.
        ['x'],
        ['x.add(1)'],
        ['back', 'back: x.add(2)'],
        ['true ? back : $v.osc(1)', 'back: front', 'front: back'],
    ])('%s %s', (value, ...before) => {
        expect(kindOf(...before.filter(Boolean), `x: ${value}`)).toBeNull();
    });
});

test.each([
    ['id($bus())', 'bus', 'const id = (b) => b'],
    ['mk().track({ gain: 1 })', 'group', 'const mk = () => $group()'],
    ['$bus().track()', 'bus', 'const kit = { track: (n) => $saw(n) }'],
])('a mixer is followed the same way: %s', (value, kind, before) => {
    expect(kindOf(before, `x: ${value}`)).toBe(kind);
});

test('functions that call each other many times over are each read once', () => {
    const fs = Array.from(
        { length: 60 },
        (_, i) =>
            `const f${i} = (a, b) => f${(i + 1) % 60}(b, a).add(f${(i + 7) % 60}(a, b)).add(a)`,
    );
    expect(kindOf(...fs, 'x: f0($v.osc(1), 1)')).toBe('video');
});

test.each([
    ['x.scale(1.02)'],
    ['x.scale(1.02).add(dots.a)', 'const dots = { a: $v.osc(1) }'],
    ['x.repeat(2).add(dot)', 'let dot = $v.osc(1)'],
    ['x.shift(0.1).add(dot)', 'let dot = $v.osc(1)'],
    ['x.mix(dot, 0.1)', 'let dot = $v.osc(1)'],
    ['back', 'back: x.scale(2)'],
])('a loop with a method no sound has is a picture: %s', (value, ...before) => {
    expect(kindOf(...before, `x: ${value}`)).toBe('video');
});

describe('what a track is', () => {
    /** Values that read the tracks `a` to `e`, and some that make a kind. */
    const VALUES = [
        '$v.osc(1)',
        '$saw(1)',
        '$bus()',
        'NAME',
        'NAME.add(NAME)',
        'NAME.scale(2)',
        'NAME.amp(NAME)',
        'NAME.add($v.osc(1))',
        '$saw(1).add(NAME)',
        'pics[0].add(NAME)',
        'NAME.hue(0.1)',
        'NAME.toCV()',
        'NAME as VideoSignal',
        'NAME as VideoTrack',
        '$v.group()',
        'true ? NAME : NAME',
        'true ? NAME : $v.osc(1)',
        'twice(NAME)',
        'loop(NAME)',
        'held',
    ];
    const NAMES = ['a', 'b', 'c', 'd', 'e'];

    test('does not depend on the order of the lines', () => {
        const random = seededRandom(5);
        const pick = <T>(from: readonly T[]): T => from[random(from.length)];
        const value = () => pick(VALUES).replaceAll('NAME', () => pick(NAMES));
        const seen = new Set<string | null>();
        for (let i = 0; i < 800; i++) {
            const before = [
                'const pics = [1]',
                'const twice = (s) => s.add(s)',
                'const loop = (s) => s ? loop(s).add(1) : s',
                `const held = ${pick(NAMES)}.add(1)`,
            ];
            const tracks = NAMES.map((name) => `${name}: ${value()}`);
            const source = [...before, ...tracks].join('\n');
            const kinds = kindsIn(source);
            tracks.forEach((track, k) => {
                const others = tracks.toSpliced(k, 1).toReversed();
                const moved = [...before, track, ...others].join('\n');
                expect(kindsIn(moved), source).toEqual(kinds);
            });
            Object.values(kinds).forEach((kind) => seen.add(kind));
        }
        expect(seen).toEqual(new Set(['bus', 'video', null]));
    });

    test('is told through many tracks that read each other', () => {
        const lines = Array.from(
            { length: 200 },
            (_, i) =>
                `t${i}: t${(i + 1) % 200}.add(t${(i * 7) % 200}).range(t${(i * 31) % 200})`,
        );
        expect(kindOf(...lines, 'x: t0')).toBeNull();
        expect(kindOf(...lines, 'x: t0', 't200: $v.osc(1)')).toBeNull();
        lines[150] = 't150: t151.add(t9.add($v.osc(1)))';
        expect(kindOf(...lines, 'x: t0')).toBe('video');
        lines[150] = 't150: $saw(1).add(t9.add($v.osc(1)))';
        expect(kindOf(...lines, 'x: t0')).toBeNull();
    });
});

/**
 * A method that sound has too tells a picture only by what it is called on or
 * with, so a module named as a picture's method must be among the shared ones.
 */
test('every picture method that something else has is a shared one', () => {
    const others = new Set([
        ...schemas.flatMap(({ name }) => name.slice(1).split('.')),
        ...getReservedMemberNames(),
        ...Object.getOwnPropertyNames(Array.prototype),
        ...Object.getOwnPropertyNames(String.prototype),
    ]);
    const names = VIDEO_CHAIN.map(({ name }) => name);
    const both = names.filter((name) => others.has(name));
    expect(both.length).toBeGreaterThan(5);
    expect(both.filter((name) => pictureMethod(name) !== 'shared')).toEqual([]);
    expect(names.filter((name) => pictureMethod(name) === null)).toEqual([
        'toCV',
    ]);
});

test('of the tracks of the docs, only the pictures read as pictures', () => {
    const pictures = DOC_EXAMPLES.flatMap(({ code }) =>
        Object.entries(kindsIn(code))
            .filter(([, kind]) => kind === 'video')
            .map(([name]) => name),
    );
    expect([...new Set(pictures)].toSorted()).toEqual([
        'all',
        'back',
        'ball',
        'beam',
        'beat',
        'camera',
        'cells',
        'clip',
        'clouds',
        'dot',
        'drift',
        'echo',
        'glow',
        'lines',
        'loop',
        'over',
        'pair',
        'photo',
        'picture',
        'ring',
        'screen',
        'shape',
        'shapes',
        'show',
        'stars',
        'trail',
        'tunnel',
        'wave',
        'zoom',
    ]);
});

test('a run is told which tracks end with a `.track(...)` of their own', () => {
    const source = [
        'const look = $v.osc(1).track({ x: 1 })',
        'plain: $saw(1)',
        'own: $saw(1).track({ gain: 1 }).scope()',
        'pic: ($v.osc(1).track({ x: 1 }) as VideoTrack)',
        'elsewhere: look',
        'either: on ? $v.osc(1).track() : look',
    ].join('\n');
    const { trackCallSpans } = lowerSlotsForRuntime(
        buildPatchDocumentTree(parseShoreline(source, { cache: false })),
    );
    expect(
        trackCallSpans
            .filter(({ callsTrack }) => callsTrack)
            .map(({ label }) => label.name),
    ).toEqual(['own', 'pic']);
});

test('a run is told the kind of every track before its value', () => {
    const { trackCallSpans } = lowerSlotsForRuntime(
        buildPatchDocumentTree(
            parseShoreline(
                'lead: $saw(1)\npic: $v.osc(1)\nverb: $bus()\ndrums: $group()',
                { cache: false },
            ),
        ),
    );
    expect(trackCallSpans.map(({ kind, label }) => [label.name, kind])).toEqual(
        [
            ['lead', null],
            ['pic', 'video'],
            ['verb', 'bus'],
            ['drums', 'group'],
        ],
    );
});
