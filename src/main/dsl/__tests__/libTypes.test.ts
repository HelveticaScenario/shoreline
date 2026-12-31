/**
 * The generated DSL lib declares the collection types cleanly, and the
 * language server types patches with it the way the editor shows them.
 */

import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { buildDeclarations } from '../typescriptLibGen';
import { libErrors } from './libErrors';
import { setUpDiagnostics } from '../../../lsp/__tests__/diagnosticsHarness';

const { libSource } = buildDeclarations(schemas);

const { errorsIn } = setUpDiagnostics();

describe('generated DSL lib', () => {
    test('names only types it declares', () => {
        expect(libErrors(libSource)).toEqual([]);
        expect(libErrors('declare const a: Missing;')).toEqual([
            expect.stringContaining("Cannot find name 'Missing'"),
        ]);
    });

    test('lib includes $cycle and .cycle() while omitting explicit id and KitPattern.lanes', () => {
        expect(libSource).toContain('export function $cycle');
        expect(libSource).toMatch(/^\s*cycle\s*\(/m);
        expect(libSource).toContain('export type CycleConfig');
        expect(libSource).toContain('export type KitCycleConfig');
        expect(libSource).not.toContain('type DropFirst');
        expect(libSource).toContain('type KitOutputs');
        expect(libSource).not.toMatch(/\bid\?:\s*string/);
        const kitStart = libSource.indexOf('interface KitPattern');
        expect(kitStart).toBeGreaterThan(-1);
        const kitEnd = libSource.indexOf('\n}', kitStart);
        expect(libSource.slice(kitStart, kitEnd)).not.toMatch(/\blanes\s*\(/);
        expect(libSource.slice(kitStart, kitEnd)).toMatch(/\bcycle\s*\(/);
    });

    test('kit patterns support $cycle(kit).k and kit.cycle().k while rejecting lanes', async () => {
        expect(
            await errorsIn(`
                const drums = $\`bd sd\`.kit();
                kick: $tr808.kick($cycle(drums, { groove: 0 }).k.bd);
                snare: $tr808.snare(drums.cycle({ ribbon: [0, 2] }).k.sd);
                const custom = $\`hat\`.kit(['hat']);
                hihat: $tr808.hiHat(custom.cycle().k.hat);
                hihat2: $tr808.hiHat(custom.cycle().scope().k.hat);
            `),
        ).toEqual([]);
        expect(
            await errorsIn(`
                const drums = $\`bd sd\`.kit();
                const bad = $cycle(drums, { lanes: 3 });
            `),
        ).toHaveLength(1);
        expect(
            await errorsIn(`
                const drums = $\`bd sd\`.kit();
                const bad = drums.cycle({ lanes: 3 });
            `),
        ).toHaveLength(1);
    });

    test('.pianoroll() and .scope() keep a pattern a pattern, and a kit a kit', async () => {
        expect(
            await errorsIn(`
                const seq: Pattern = $\`0 2 4\`.pianoroll({ trace: true }).fast(2).scale('c(major)');
                lead: $saw(seq.pianoroll()).amp($perc(seq.pianoroll()));
                const drums = $\`bd sd\`.kit().pianoroll();
                kick: $tr808.kick(drums.k.bd.pianoroll().fast(2));
                const scoped: Pattern = $\`0 2 4\`.scope({ range: [0, 5] }).fast(2).scale('c(major)');
                snare: $tr808.snare($\`bd sd\`.kit().scope().k.sd.scope().fast(2));
                saw: $saw(scoped.scope()).amp($perc(scoped.scope()._gate));
                sine: $sine($sine('1hz').pianoroll().range('c3', 'c4'));
            `),
        ).toEqual([]);
        expect(
            await errorsIn(`
                const drums = $\`bd sd\`.kit().pianoroll();
                const bad = drums.scale('c(major)');
            `),
        ).toHaveLength(1);
    });

    test('collections index and iterate as one-lane collections', async () => {
        const patchErrors = await errorsIn(`
                const pair = $saw(['c3', 'e3']);
                out: pair[0].amp(2);
                out2: pair[1][0].add(1);
                for (const voice of $sine(['c3', 'g3'])) voice.scope();
                $deferred(2)[1].set($sine('c3'));
                out3: $saw([pair[0], pair[1][0]]);
                const ranged = $r($sine('1hz'), $sine('2hz')[0]).range(0, 1);
                out4: $sine($clock._tempo.div(60));
                const tap = $trackTap('bass');
                tap[0].level.range(0, 1);
                for (const c of tap) c.panning.range(-1, 1);
                const seq = $('[c4,e4] [g4,b4]');
                out5: $perc(seq[1]);
                out6: $perc(seq[1]._trig);
                for (const voice of seq) voice._gate.scope();
            `);
        expect(patchErrors).toEqual([]);
    });

    test('arithmetic chains off collections, ranged collections and patterns', async () => {
        const patchErrors = await errorsIn(`
                out: $sine('c3').add(1).sub(0.5).mul(2).div(4).exp(2);
                out2: $sine('1hz').range(0, 1).mul($('1 2'));
                out3: $('0 2 4').add(1);
            `);
        expect(patchErrors).toEqual([]);
    });

    test('concat joins collections of one type and keeps that type', async () => {
        const patchErrors = await errorsIn(`
                out: $sine('c3').concat($saw('e3'));
                const r = $sine('1hz').range(0, 1).concat($sine('2hz')).range(0, 5);
                const oscs = $enosc('c3').concat($enosc('g3'));
                out2: oscs._all;
                out3: $saw(oscs);
                const seq = $('c4 e4').concat($('g3 b3'));
                out4: $perc(seq._trig);
                const s = seq.concat($('c5'))._gate.scope();
                const tap = $trackTap('bass').concat($trackTap('lead'));
                const lvl = tap.level.range(0, 1);
            `);
        expect(patchErrors).toEqual([]);
    });

    test('a module with several outputs takes any signal in concat', async () => {
        expect(
            await errorsIn(`
                const r = $enosc('c3').concat($sine('c3'))._root.scope();
                out: $saw('c3').lpf('c5').concat($enosc('c3'))._24db;
                verb: $bus((mix) => mix.lpf('c5').concat($sine('c3')));
            `),
        ).toEqual([]);
    });

    test('a pattern rejects a collection of another type in concat', async () => {
        expect(
            await errorsIn(`const bad = $('c4').concat($enosc('c3'));`),
        ).toHaveLength(1);
    });

    test('a module with several outputs takes no plain value in concat', async () => {
        expect(
            await errorsIn(`const bad = $enosc('c3').concat('g3');`),
        ).toHaveLength(1);
    });

    test('$v.video exposes _playhead as an unbounded Collection, kept by preview and dropped by chains', async () => {
        expect(
            await errorsIn(`
                const clip = $v.video('/clips/loop.mp4');
                out: $sine(clip._playhead.mul(100));
                clip.preview()._playhead.scope();
                $v.preview(clip)._playhead.scope();
                clip._playhead.range(0, 1, 0, 10).scope();
                pic: clip.hue(clip._playhead);
            `),
        ).toEqual([]);
        expect(
            await errorsIn(
                `const bad = $v.video('/clips/loop.mp4')._playhead.range(0, 1);`,
            ),
        ).toHaveLength(1);
        expect(
            await errorsIn(
                `const bad = $v.video('/clips/loop.mp4').invert()._playhead;`,
            ),
        ).toHaveLength(1);
        expect(
            await errorsIn(
                `const bad = $v.image('/pictures/a.png')._playhead;`,
            ),
        ).toHaveLength(1);
    });

    test('an arithmetic method needs its operand', async () => {
        const patchErrors = await errorsIn(`out: $sine('c3').add();`);
        expect(patchErrors).toHaveLength(1);
    });

    test('an empty array takes the type of what it is given, and untyped names are any', async () => {
        expect(
            await errorsIn(`
                const seqs = [];
                for (let i = 0; i < 3; i++) seqs.push($('c e g'));
                out: $sine(seqs).amp($perc(seqs));
                const bad = seqs[0].notAMethod();
                const voice = (s) => $saw(s);
                let later;
                later = voice('c3');
            `),
        ).toEqual([
            [
                expect.anything(),
                'notAMethod',
                expect.stringContaining("'notAMethod' does not exist"),
            ],
        ]);
    });
});

describe('pipe over an array', () => {
    test('passes each item with its own type', async () => {
        expect(
            await errorsIn(`
mix: $saw('c3').pipe((sound, cutoff) => sound.lpf(cutoff), ['200hz', '800hz', '3200hz'])
oct: $saw('c3').pipe((sound, octave) => sound.lpf(octave), [0, 1, 2])
`),
        ).toEqual([]);
    });

    test('passes an item that is a list as a list', async () => {
        expect(
            await errorsIn(`
chord: $saw('c3').pipe((sound, cutoffs) => sound.lpf(cutoffs), [[200, 400], [800, 1600]])
gains: $saw('c3').pipe((sound, gains) => $amp(sound, gains), [[1, 2], [3]])
`),
        ).toEqual([]);
    });

    test('still refuses an item that is no signal', async () => {
        expect(
            (
                await errorsIn(
                    "mix: $saw('c3').pipe((sound, cutoff) => sound.lpf(cutoff), ['200hz', 'loud'])",
                )
            ).map(([, text]) => text),
        ).toEqual(['cutoff']);
    });
});

describe('track labels in the editor', () => {
    const labelErrors = errorsIn;

    test("a bus track's name takes sends and has the bus's controls", async () => {
        expect(
            await labelErrors(`
verb: $bus((mix) => mix.plate().wet(2)).track({ gain: 3 })
echo: $bus((mix) => mix.mi.chorus().delay(0.25))
room: $bus((mix) => mix.pipe((s) => s.lpf('c5')))
kick: $sine('c1')
bass: $saw('c2').amp(kick.active).track({ sends: [verb, 2] })
lead: $saw('c3').track({ pan: kick.panning, sends: [verb, [echo, 2], room] }).scope()
pad: $sine('c4').amp(verb.active).gain(verb.level)
`),
        ).toEqual([]);
    });

    test('a track name reads above its label and holds its track', async () => {
        expect(
            await labelErrors(`
pad: $saw('c3').comp({ sidechain: kick })
const level = () => kick.level
kick: $sine('c1')
`),
        ).toEqual([]);
        expect(
            await labelErrors(`
bass: $saw('c2')
bass = $sine('c3')
`),
        ).toEqual([
            [
                expect.anything(),
                'bass',
                expect.stringContaining("Cannot assign to track 'bass'."),
            ],
        ]);
    });

    test("a bus track's name plays no audio", async () => {
        expect(
            await labelErrors(`
verb: $bus((mix) => mix.plate())
pad: $sine('c4').amp($motionFollower(verb))
`),
        ).toHaveLength(1);
    });

    test("a bus's function may return any signal", async () => {
        expect(
            await labelErrors(`
verb: $bus((mix) => mix.reverb())
fold: $bus((mix) => mix.fold(2).lpf('c5'))
wide: $bus((mix) => mix.concat($sine('c3')))
lead: $saw('c3').track({ sends: [verb, fold, wide] })
`),
        ).toEqual([]);
        expect(
            await labelErrors(`
a: $bus()
b: $bus((mix) => mix.reverb()).track({ sends: a })
`),
        ).toHaveLength(1);
        expect(
            await labelErrors(`
low: $bus((mix) => mix.xover()._low)
steep: $bus((mix) => mix.lpf('c5')._24db.plate())
ladder: $bus((mix) => mix.lpfLadder('c5')._12db)
lead: $saw('c3').track({ sends: [low, steep, ladder] })
`),
        ).toEqual([]);
    });

    test('a send level is any signal but a track name', async () => {
        expect(
            await labelErrors(`
verb: $bus((mix) => mix.plate())
kick: $sine('c1')
a: $saw('c3').track({ sends: [verb, 2] })
b: $saw('c3').track({ sends: [verb, $sine('1hz').range(0, 5)] })
c: $saw('c3').track({ sends: [[verb, $c(kick)], [verb, 'c4'], [verb, [1, 2]]] })
d: $saw('c3').track({ sends: [verb, kick.level] })
x: $bus((mix) => mix.reverb().concat($sine('c3')))
`),
        ).toEqual([]);
        expect(
            await labelErrors(`
verb: $bus((mix) => mix.plate())
kick: $sine('c1')
a: $saw('c3').track({ sends: [verb, kick] })
`),
        ).toHaveLength(1);
    });

    test('a bus or group is not a signal', async () => {
        expect(await labelErrors(`fx: $lpf($bus(), 'c5')`)).toHaveLength(1);
        expect(await labelErrors(`fx: $bus().lpf('c5')`)).toHaveLength(1);
        expect(await labelErrors(`fx: $group().lpf('c5')`)).toHaveLength(1);
    });

    test('a bus itself, and a bus track sending, are errors', async () => {
        expect(
            await labelErrors(`
const b = $bus()
lead: $saw('c3').track({ sends: b })
`),
        ).toHaveLength(1);
        expect(
            await labelErrors(`
a: $bus()
b: $bus().track({ sends: a })
`),
        ).toHaveLength(1);
    });

    test('a name reads before its label', async () => {
        expect(
            await labelErrors(`
bass: $saw('c2').amp(kick)
kick: $sine('c1')
`),
        ).toEqual([]);
    });

    test('only a bus is a send target', async () => {
        expect(
            await labelErrors(`
kick: $sine('c1')
lead: $saw('c3').track({ sends: kick })
`),
        ).toHaveLength(1);
    });

    test('a track has no chain methods but scope', async () => {
        expect(await labelErrors(`lead: $saw('c3').track().lpf('c4')`)).toEqual(
            [
                ['SL1008', 'track', expect.stringContaining('whole value')],
                [
                    2339,
                    'lpf',
                    "Property 'lpf' does not exist on type 'Track<CollectionWithRange>'.",
                ],
            ],
        );
    });

    test('a name bound to an untyped value is a signal', async () => {
        expect(
            await labelErrors(`
const chain = (s) => s.lpf(1)
lead: chain($saw('c3'))
lead2: lead.lpf(2)
`),
        ).toEqual([]);
    });

    test('a bus name sends before its label', async () => {
        expect(
            await labelErrors(`
lead: $saw('c3').track({ sends: verb })
verb: $bus((mix) => mix.plate())
`),
        ).toEqual([]);
    });

    test('tracks that read each other both keep their type', async () => {
        expect(
            await labelErrors(`
kick: $sine('c1').amp(bass.active)
bass: $saw('c2').amp(kick.active)
const a = kick.nothing
const b = bass.nothing
`),
        ).toHaveLength(2);
    });

    test('labels are not reported as unused', async () => {
        expect(await labelErrors(`lead: $saw('c3')`)).toEqual([]);
    });

    test('a group chain is a group, and sends and nesting type-check', async () => {
        expect(
            await labelErrors(`
verb: $bus((mix) => mix.plate())
kick$drums: $sine('c1').track({ sends: verb })
drums$rhythm: $group((mix) => mix.reverb().lpf('c5')).track({ gain: 3, sends: [verb, 2] })
rhythm$2: $group()
pad: $sine('c4').amp($motionFollower(drums)).amp(drums.active)
`),
        ).toEqual([]);
    });

    test('a suffix naming a group is clean', async () => {
        expect(
            await labelErrors(`
kick$drums: $sine('c1')
drums$rhythm: $group((mix) => mix.reverb())
rhythm: $group()
`),
        ).toEqual([]);
    });

    test('a suffix naming a group that ends in a module with several outputs is clean', async () => {
        expect(
            await labelErrors(`
kick$drums: $sine('c1')
drums$rhythm: $group((mix) => mix.lpf('c7'))
hat$rhythm: $noise()
rhythm: $group((mix) => mix.lpfLadder('c6')._12db)
`),
        ).toEqual([]);
    });

    test('a suffix naming a track that is not a group is flagged', async () => {
        expect(
            await labelErrors(`
kick$bass: $sine('c1')
bass: $saw('c2')
hat$fx: $noise()
fx: $sine('c5')
`),
        ).toEqual([
            [
                expect.anything(),
                'bass',
                expect.stringMatching(/^bass is not a group/),
            ],
            [
                expect.anything(),
                'fx',
                expect.stringMatching(/^fx is not a group/),
            ],
        ]);
    });

    test('a group the editor cannot type is left to the run', async () => {
        expect(
            await labelErrors(`
const fx = (g) => g
kick$drums: $sine('c1')
drums: fx($group())
hat$perc: $noise().amp(perc.active)
perc: $group((mix) => mix.amp(hat.active))
wide$pads: $sine('c4')
pads: $group((mix) => mix.reverb().concat($sine('c3')))
`),
        ).toEqual([]);
    });

    test('a bus track with a group suffix is flagged', async () => {
        expect(
            await labelErrors(`
verb$fx: $bus((mix) => mix.plate())
fx: $group()
`),
        ).toEqual([
            [expect.anything(), 'fx', expect.stringMatching(/^verb is a bus/)],
        ]);
    });

    test('a label named after a global is flagged on its name', async () => {
        const patch = `Math: $saw('c2')\n_console$2: $sine('c3')\nlead: $saw('c3')`;
        const found = await errorsIn(patch);
        expect(found.map(([, text]) => text)).toEqual(['Math', 'console']);
    });

    test('a soloed bus track is flagged on its prefix', async () => {
        const patch = `S_verb: $bus((mix) => mix.reverb())\n_S_echo: $bus((mix) => mix.delay(0.25)).track({ gain: 2 })\n_fx: $bus()\nS_lead: $saw('c3')`;
        const found = await errorsIn(patch);
        expect(found.map(([, text]) => text)).toEqual(['S_', '_S_']);
    });
});
