/** What the editor says of names that the globals, `$v` and pictures lack, as a label does what they are for. */
import { MISSING_MEMBERS } from '@shoreline/lang';
import { describe, expect, test } from 'vitest';
import { exec } from '../../main/dsl/video/__tests__/videoExec';
import { completeAt } from './completionHarness';
import { setUpDiagnostics } from './diagnosticsHarness';
import { runError } from './runError';
import { client } from './sharedClient';

const { errorsIn } = setUpDiagnostics();

describe('an error is shown once and says what the run says', () => {
    test.each([
        ['$v.out($v.osc(1))', 'out'],
        ['$v.osc(1).out()', 'out'],
        ['back: $v.osc(1).out()', 'out'],
        ['back: $v.out($v.osc(1))\ntop: back.hue(0.1)', 'out'],
        ['back: $v.osc(1).out()\ntop: back.hue(0.1)', 'out'],
        ['const v = $v\nv.out(v.osc(1))', 'out'],
        ['let v = $v\nv.out(v.osc(1))', 'out'],
        ['const { out } = $v\nout($v.osc(1))', 'out'],
        ['const { osc } = $v\nosc(1).out()', 'out'],
        ['const { out } = $v.osc(1)\nout()', 'out'],
        ['const o = { v: $v }\no.v.out(o.v.osc(1))', 'out'],
        ['const o = { p: $v.osc(1) }\no.p.out()', 'out'],
        ['const all = [$v.osc(1)].map((p) => p.out())', 'out'],
        ['back: $v.osc(1)\n$v.setEndOfChainCb((mix) => mix.out())', 'out'],
        ['back: $v.osc(1)\n$v.setEndOfChainCb((mix) => $v.out(mix))', 'out'],
        ['back: $v.osc(1).pipe((p) => p.out())', 'out'],
        ['$v.osc(1).out()\nhold$1: $v.src(0)', 'out'],
        ['$v.scopeXY($sine(1)).out()', 'out'],
        ['$scopeXY($sine(1))', '$scopeXY'],
        ['beam: $scopeXY($stereo($sine(1), $sine(2)))', '$scopeXY'],
        ['beam: $scopeXY($sine(1), { intensity: 1 }).hue(0.1)', '$scopeXY'],
        [
            '_beam: $scopeXY($sine(1)).track({ x: 1 })\ntop: beam.hue(0.1)',
            '$scopeXY',
        ],
        ['beam$1: $scopeXY($sine(1))\nshow: $v.src(1)', '$scopeXY'],
        ['$scopeXY($sine(1))\nhold$1: $v.src(0)', '$scopeXY'],
        [
            'const s = $scopeXY\nbeam: s($sine(1))\ntop: beam.hue(0.1)',
            '$scopeXY',
        ],
        ['const s = $scopeXY($sine(1))\nbeam: s.hue(0.1)', '$scopeXY'],
        ['beam: $scopeXY\ntop: beam.hue(0.1)', '$scopeXY'],
        ['const s = $scopeXY\nbeam: s\ntop: beam.hue(0.1)', '$scopeXY'],
        ['let s = $scopeXY\nbeam: s($sine(1))\ntop: beam.hue(0.1)', '$scopeXY'],
        [
            'let s: any\ns = $scopeXY($sine(1))\nbeam: s\ntop: beam.hue(0.1)',
            '$scopeXY',
        ],
        [
            'const kit = { s: $scopeXY }\nbeam: kit.s($sine(1))\ntop: beam.hue(0.1)',
            '$scopeXY',
        ],
        [
            'const all = [$scopeXY($sine(1))]\nbeam: all[0]\ntop: beam.hue(0.1)',
            '$scopeXY',
        ],
        [
            'beam: [1].map(() => $scopeXY($sine(1)))[0]\nmid: beam.add(1)\ntop: mid.hue(0.1)',
            '$scopeXY',
        ],
        ['beam: $scopeXY($stereo(x := $sine(1), x.gain(1)))', '$scopeXY'],
        ['beams: [$sine(1)].map($scopeXY)[0]', '$scopeXY'],
        ['back: $v.osc(1).mult($scopeXY($sine(1)))', '$scopeXY'],
        [
            'back: $v.osc(1)\n$v.setEndOfChainCb((mix) => mix.add($scopeXY($sine(1))))',
            '$scopeXY',
        ],
        [
            'back: $v.feedback((prev) => prev.add($v.osc(1)), { zoom: 1.1 })',
            'feedback',
        ],
        [
            'const loop = $v.feedback((prev) => prev.r)\nback: loop\ntop: back.hue(0.1)',
            'feedback',
        ],
        [
            'const tape = $v.buffer()\ntape.write($v.osc(1).add(tape.read({ zoom: 1.1 })))\nshow: tape.read()\ntop: show.hue(0.1)',
            'buffer',
        ],
        ['const tape: any = 1\nback: $v.osc(1).write(tape)', 'write'],
        ['const all = [$v.osc(1)].map((p) => p.write(p))', 'write'],
    ])('%s', async (patch, at) => {
        const said = runError(patch);
        expect(
            Object.values(MISSING_MEMBERS).map((messages) => messages.get(at)),
        ).toContain(said);
        const errors = await errorsIn(patch);
        expect(errors.map(([, text, message]) => [text, message])).toEqual([
            [at, said],
        ]);
    });
});

test('what the errors say to write runs', () => {
    const said = Object.values(MISSING_MEMBERS).flatMap((messages) => [
        ...messages.values(),
    ]);
    const patches = said.map((message) =>
        [...message.matchAll(/`(\w+(?:\$\d+)?: [^`]+)`/g)].map(
            ([, line]) => line,
        ),
    );
    for (const lines of patches) {
        expect(lines).not.toEqual([]);
        expect(exec(lines.join('\n')).video!.tracks).toHaveLength(lines.length);
    }
});

test('says of an out what the function of $v.setEndOfChainCb can do', async () => {
    for (const out of ['mix.hue(0.1).out()', '$v.out(mix.hue(0.1))']) {
        const [[, , message]] = await errorsIn(
            `back: $v.osc(1)\n$v.setEndOfChainCb((mix) => ${out})`,
        );
        expect(message).toContain(
            'In `$v.setEndOfChainCb`, return the picture.',
        );
    }
    const returned =
        'back: $v.osc(1)\n$v.setEndOfChainCb((mix) => mix.hue(0.1))';
    expect(await errorsIn(returned)).toEqual([]);
    expect(exec(returned).video!.main.pass).not.toBeNull();
});

test('still says what a sound lacks beside a $scopeXY', async () => {
    const errors = await errorsIn(
        'let s = $scopeXY\nbeam: s($sine(1))\nbass: $saw(1)\ntop: bass.nope()',
    );
    expect(errors.map(([, text]) => text)).toEqual(['$scopeXY', 'nope']);
});

test('leaves .out() on a sound to its own error', async () => {
    const errors = await errorsIn('bass: $saw(1).out()');
    expect(errors).toHaveLength(1);
    expect(errors[0][2]).toMatch(/^Property 'out' does not exist on type '/);
});

test('completion offers none of them', async () => {
    const globals = await completeAt(client, 'beam: $s|');
    expect(globals.labels).toContain('$sine');
    for (const name of MISSING_MEMBERS.global.keys()) {
        expect(globals.labels).not.toContain(name);
    }
    const ofLibrary = await completeAt(client, 'back: $v.|');
    expect(ofLibrary.labels).toContain('src');
    expect(ofLibrary.labels).toEqual(
        expect.not.arrayContaining([...MISSING_MEMBERS.$v.keys()]),
    );
    const ofPicture = await completeAt(client, 'back: $v.osc(1).|');
    expect(ofPicture.labels).toContain('hue');
    for (const name of MISSING_MEMBERS.picture.keys()) {
        expect(ofPicture.labels).not.toContain(name);
    }
});
