import { describe, expect, test } from 'vitest';
import { collect } from './signalSiteHarness';
import { startClient } from './sharedClient';

startClient();

describe('fold sites', () => {
    /** Each fold of `source` as `<value>‹<hint>›`, in source order. */
    async function folds(source: string): Promise<string[]> {
        return (await collect(source))
            .filter((site) => site.fold)
            .map(
                (site) =>
                    `${source.slice(site.start, site.end)}‹${site.output ? `._${site.output}` : ''}.mono()›`,
            );
    }

    const wide = `const wide = $stereo($saw('c3'), $saw('g3'))\n`;

    test('a stereo value into an input that folds', async () => {
        expect(await folds(`${wide}out: $enosc(wide)`)).toEqual([
            'wide‹.mono()›',
        ]);
        expect(
            await folds(`${wide}out: $plate($saw('c3'), { decay: wide })`),
        ).toEqual(['wide‹.mono()›']);
        expect(await folds(`${wide}out: wide.enosc()`)).toEqual([
            'wide‹.mono()›',
        ]);
        expect(
            await folds(
                `${wide}out: $sampler('kick.wav', 5, { slice: [[0, 0.5], wide] })`,
            ),
        ).toEqual(['wide‹.mono()›']);
    });

    test('a mono out folds what it sends', async () => {
        expect(await folds(`out$0m: $stereo(0, 1)`)).toEqual([
            '$stereo(0, 1)‹.mono()›',
        ]);
        expect(await folds(`${wide}out$0m: wide.lpf('c5')`)).toEqual([
            "wide.lpf('c5')‹._12db.mono()›",
        ]);
    });

    test('an input read side by side does not fold', async () => {
        expect(await folds(`${wide}out: $pan(wide, 2)`)).toEqual([]);
        expect(await folds(`${wide}out$0m: $mono(wide)`)).toEqual([]);
        expect(await folds(`${wide}out$0m: wide.mono()`)).toEqual([]);
    });

    test('a lifted module carries what its inputs carry', async () => {
        expect(
            await folds(`${wide}out: $enosc(wide.lpf('c5').add(1))`),
        ).toEqual(["wide.lpf('c5').add(1)‹.mono()›"]);
        expect(await folds(`out$0m: $saw('c3').lpf('c5')`)).toEqual([]);
        expect(await folds(`out: $enosc($saw($sine('1hz')))`)).toEqual([]);
    });

    test('a signal group carries the channels of its signals', async () => {
        expect(await folds('out$0m: $`0`.add($g1(0))')).toEqual([]);
        expect(await folds(`out$0m: $saw($g1(['c3', 'e3']))`)).toEqual([]);
        expect(await folds(`${wide}out$0m: $saw('c3').add($g1(wide))`)).toEqual(
            ["$saw('c3').add($g1(wide))‹.mono()›"],
        );
        expect(
            await folds(
                'const $g1 = () => $stereo(0, 1)\nout$0m: $`0`.add($g1(0))',
            ),
        ).toEqual(['$`0`.add($g1(0))‹.mono()›']);
    });

    test('a lane or slice carries its collection’s channels', async () => {
        expect(await folds(`out$0m: $saw('c3').lane(0)`)).toEqual([]);
        expect(await folds(`out$0m: $saw(['c3', 'e3']).slice(0, 1)`)).toEqual(
            [],
        );
        expect(await folds(`${wide}out$0m: wide.lane(0)`)).toEqual([
            'wide.lane(0)‹.mono()›',
        ]);
    });

    test('a pattern’s cycle is mono', async () => {
        expect(await folds(`out$0m: $('c3 e3').cycle()`)).toEqual([]);
        expect(await folds('out$0m: $saw($`c3 e3`.cycle())')).toEqual([]);
    });

    test('.cycle() folds stereo config inputs like $cycle()', async () => {
        const setup = `${wide}const g = $groove({ timing: [0, 0.3], grid: 8 })\n`;
        expect(
            await folds(
                `${setup}out: $saw($\`c4 e4\`.cycle({ groove: g, playhead: $clock, velocity: wide }))`,
            ),
        ).toEqual(['wide‹.mono()›']);
        expect(
            await folds(
                `${setup}out: $saw($cycle($\`c4 e4\`, { groove: g, playhead: $clock, velocity: wide }))`,
            ),
        ).toEqual(['wide‹.mono()›']);
        expect(
            await folds(
                `${setup}out: $saw($\`c4 e4\`.cycle({ groove: wide, playhead: wide }))`,
            ),
        ).toEqual(['wide‹.mono()›', 'wide‹.mono()›']);
    });

    test('kit patterns and kit cycles are mono', async () => {
        const setup = 'const kit = $`bd sd`.kit()\n';
        expect(await folds(`${setup}out: $tr808.kick(kit.k.bd)`)).toEqual([]);
        expect(
            await folds(`${setup}out: $tr808.kick(kit.cycle().k.bd)`),
        ).toEqual([]);
        expect(
            await folds(`${setup}out: $tr808.kick($cycle(kit).k.bd)`),
        ).toEqual([]);
        expect(await folds('out: $tr808.kick($`bd sd`.kit().k.bd)')).toEqual(
            [],
        );
        expect(await folds('out$0m: $`bd sd`.kit().cycle().k.bd')).toEqual([]);
    });

    test('a crossfade lifts with its playhead', async () => {
        expect(
            await folds(`${wide}out$0m: $cross(3, wide.range(0, 1))`),
        ).toEqual(['$cross(3, wide.range(0, 1))‹.mono()›']);
        expect(
            await folds(`out$0m: $cross(3, $sine('1hz').range(0, 1), [0, 5])`),
        ).toEqual([]);
    });

    test('a track tap’s controls are mono', async () => {
        const tap = `bass2: $saw('c2')\nconst bass = $trackTap('bass')\n`;
        expect(
            await folds(`${tap}out: $sine('c5').track({ pan: bass.panning })`),
        ).toEqual([]);
        expect(await folds(`${tap}out$0m: bass.level`)).toEqual([]);
        expect(await folds(`${tap}out$0m: bass['level']`)).toEqual([]);
        expect(
            await folds(`${tap}const { active } = bass\nout$0m: active`),
        ).toEqual([]);
        expect(await folds(`${tap}out$0m: bass`)).toEqual(['bass‹.mono()›']);
    });

    test('either side of a choice may be the value', async () => {
        expect(await folds(`${wide}const x = 0 || wide\nout$0m: x`)).toEqual([
            'x‹.mono()›',
        ]);
        expect(await folds(`const x = 0 || $saw('c3')\nout$0m: x`)).toEqual([]);
        const coin = `const coin = Math.random() > 0.5\n`;
        expect(
            await folds(
                `${coin}const x = coin ? $saw('c3') : $sine('c3')\nout$0m: x`,
            ),
        ).toEqual([]);
        expect(
            await folds(
                `${wide}${coin}const x = coin ? $saw('c3') : wide\nout$0m: x`,
            ),
        ).toEqual(['x‹.mono()›']);
        expect(
            await folds(`const x = undefined ?? $saw('c3')\nout$0m: x`),
        ).toEqual([]);
    });

    test('a destructured const carries what it takes', async () => {
        expect(
            await folds(`const { _cv: pitch } = $('c3')\nout$0m: pitch`),
        ).toEqual([]);
        expect(await folds(`const { _cv } = $('c3')\nout$0m: _cv`)).toEqual([]);
        expect(
            await folds(
                `const [a, b] = [$saw('c3'), $stereo(0, 1)]\nout$0m: a\nout2$0m: b`,
            ),
        ).toEqual(['b‹.mono()›']);
        expect(
            await folds(`${wide}const [a = wide] = [$saw('c3')]\nout$0m: a`),
        ).toEqual(['a‹.mono()›']);
    });

    test('plain values, patterns and controls are mono', async () => {
        expect(await folds(`out: $enosc('c3')`)).toEqual([]);
        expect(await folds(`out: $enosc($('c3 e3'))`)).toEqual([]);
        expect(await folds(`const n = 3\nout: $enosc(n)`)).toEqual([]);
        expect(await folds(`out$0m: $saw($clock._tempo)`)).toEqual([]);
    });

    test('a buffer reader carries what its buffer records', async () => {
        expect(
            await folds(
                `${wide}out: $enosc($delayRead($buffer(wide, 1), 0.1))`,
            ),
        ).toEqual(['$delayRead($buffer(wide, 1), 0.1)‹.mono()›']);
        expect(
            await folds(
                `const b = $buffer($saw('c3'), 1)\nout: $enosc($delayRead(b, 0.1))`,
            ),
        ).toEqual([]);
    });

    test('patterns and missing values are mono', async () => {
        expect(await folds(`out: $enosc($('c3 e3').fast(2).slow(3))`)).toEqual(
            [],
        );
        expect(
            await folds(`out$0m: $saw('c3').track({ gain: undefined })`),
        ).toEqual([]);
    });

    test('a range lifts with its bounds', async () => {
        expect(
            await folds(`out: $enosc($sine('1hz').range($stereo(0, 1), 5))`),
        ).toEqual(["$sine('1hz').range($stereo(0, 1), 5)‹.mono()›"]);
        expect(await folds(`out: $enosc($sine('1hz').range(0, 5))`)).toEqual(
            [],
        );
    });

    test("an out's folding options", async () => {
        expect(
            await folds(`${wide}out: $saw('c3').track({ pan: wide })`),
        ).toEqual(['wide‹.mono()›']);
        expect(
            await folds(`${wide}out: $saw('c3').track({ gain: wide })`),
        ).toEqual([]);
        expect(
            await folds(`${wide}out$0m: $saw('c3').track({ gain: wide })`),
        ).toEqual(['wide‹.mono()›']);
        expect(
            await folds(`${wide}out$0m: $saw('c3').track({ gain: wide })`),
        ).toEqual(['wide‹.mono()›']);
    });

    test('a .track() a mono label plays through a const folds', async () => {
        expect(
            await folds(
                `${wide}const t = $saw('c3').track({ gain: wide })\nout$0m: t`,
            ),
        ).toEqual(['wide‹.mono()›']);
        expect(
            await folds(`${wide}out$0m: ($saw('c3').track({ gain: wide }))`),
        ).toEqual(['wide‹.mono()›']);
    });

    test("a stereo module's mono outputs are mono", async () => {
        expect(await folds(`out$0m: $enosc('c3')`)).toEqual([
            "$enosc('c3')‹._all.mono()›",
        ]);
        expect(await folds(`out$0m: $enosc('c3')._low`)).toEqual([]);
        expect(await folds(`const e = $enosc('c3')\nout$0m: e._root`)).toEqual(
            [],
        );
        expect(
            await folds(`out$0m: $enosc('c3').concat($enosc('g3'))._low`),
        ).toEqual([]);
        expect(await folds(`out$0m: $enosc('c3').scope()._high`)).toEqual([]);
        expect(await folds(`out$0m: $enosc('c3').pianoroll()._high`)).toEqual(
            [],
        );
    });

    test('a cycle of const bindings reads as unknown', async () => {
        expect(await folds(`const a = b\nconst b = a\nout$0m: a._low`)).toEqual(
            ['a._low‹.mono()›'],
        );
    });

    test('an array folds element by element', async () => {
        expect(await folds(`${wide}out: $enosc([wide, 'c3'])`)).toEqual([
            'wide‹.mono()›',
        ]);
    });

    test('a value only a run can tell may be stereo', async () => {
        expect(await folds(`const d = $deferred()\nout: $enosc(d)`)).toEqual([
            'd‹.mono()›',
        ]);
        expect(await folds(`const f = (x) => $enosc(x).scope()`)).toEqual([
            'x‹.mono()›',
        ]);
        expect(await folds(`out$0m: $input`)).toEqual(['$input‹.mono()›']);
        expect(await folds(`out$0m: $sampler('kick.wav', 5)`)).toEqual([
            "$sampler('kick.wav', 5)‹.mono()›",
        ]);
        expect(await folds(`out$0m: $inputMono`)).toEqual([]);
    });

    test('a collection of mono and stereo may be stereo', async () => {
        expect(await folds(`${wide}out$0m: $c($saw('c3'), wide)`)).toEqual([
            "$c($saw('c3'), wide)‹.mono()›",
        ]);
        expect(await folds(`out$0m: $c($saw('c3'), $saw('e3'))`)).toEqual([]);
    });

    test('a video playhead is mono while video audio may be stereo', async () => {
        expect(
            await folds(
                `const clip = $v.video('/clips/loop.mp4')\nout$0m: clip._playhead`,
            ),
        ).toEqual([]);
        expect(
            await folds(
                `const clip = $v.video('/clips/loop.mp4')\nout$0m: clip['_playhead']`,
            ),
        ).toEqual([]);
        expect(
            await folds(
                `const { _playhead } = $v.video('/clips/loop.mp4')\nout$0m: _playhead`,
            ),
        ).toEqual([]);
        expect(
            await folds(
                `const clip = $v.video('/clips/loop.mp4')\nout$0m: clip.preview()._playhead`,
            ),
        ).toEqual([]);
        expect(
            await folds(
                `const clip = $v.video('/clips/loop.mp4')\nout$0m: clip._playhead.mul(0.5)`,
            ),
        ).toEqual([]);
        expect(
            await folds(
                `const clip = $v.video('/clips/loop.mp4')\nout$0m: clip.audio`,
            ),
        ).toEqual(['clip.audio‹.mono()›']);
    });

    test('a fold names the file calls it comes from', async () => {
        const source = `const k = $sampler('/kick.wav', 5)\nout$0m: k.amp($sampler('/snare.wav', 5))`;
        const [site] = (await collect(source)).filter((s) => s.fold);
        expect(
            site.foldCalls?.map((call) => ({
                ...call,
                text: source.slice(call.start, call.end),
            })),
        ).toEqual([
            {
                anchor: 10,
                end: 34,
                module: '$sampler',
                start: 10,
                text: "$sampler('/kick.wav', 5)",
            },
            {
                anchor: 49,
                end: 74,
                module: '$sampler',
                start: 49,
                text: "$sampler('/snare.wav', 5)",
            },
        ]);
    });
});
