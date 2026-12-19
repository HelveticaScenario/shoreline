/**
 * `$bus()` is a bus: the mix of what tracks send to it, which its track plays
 * through the function given to it. Sends reach the bus by its track's name.
 */

import { describe, expect, test } from 'vitest';
import { cable, params } from './patchQueries';
import { runPatch } from './runPatch';

function vuLabels(patch: ReturnType<typeof runPatch>['patch']): string[] {
    const meters = patch.vuMeters as unknown as { key: string }[];
    return meters.map((m) => m.key).filter((k) => k !== '__main__');
}

/** What track `key` plays: the input of its pan stage. */
function played(patch: ReturnType<typeof runPatch>['patch'], key: string) {
    const pan = JSON.stringify([cable(`__vuPan_${key}`)]);
    return patch.modules.find(
        (m) => m.moduleType === '$pan' && JSON.stringify(m.params.pan) === pan,
    )!.params.input;
}

const BUS_UNSEEN =
    "This track's value can be a bus, but the patch can't tell from how it is written. Give the track $bus(…) itself, or a const or function that always gives one.";

describe('$bus tracks', () => {
    test("a bus's track plays what is sent to it, through its function", () => {
        const { patch } = runPatch(
            `fx: $bus((mix) => mix.lpf('1000hz'))
             dry: $saw('c3').track({ sends: fx })`,
        );
        const lpf = patch.modules.find((m) => m.moduleType === '$lpf')!;
        const [input] = lpf.params.input as { module: string }[];
        const lanes = patch.modules.find((m) => m.id === input.module)!;
        expect(lanes.moduleType).toBe('$setLanes');
        expect(lanes.params.lanes).toBe(1);
        expect(vuLabels(patch)).toEqual(['fx', 'dry']);
        expect(
            (
                patch.vuMeters as unknown as { key: string; isBus?: boolean }[]
            ).map((m) => [m.key, m.isBus === true]),
        ).toEqual([
            ['fx', true],
            ['dry', false],
            ['__main__', false],
        ]);
    });

    test('a bare $bus() is a bus track', () => {
        const { patch } = runPatch(
            `fx$2m: $bus()
             dry: $saw('c3').track({ sends: [fx, 2] })`,
        );
        expect(vuLabels(patch)).toEqual(['fx', 'dry']);
    });

    test('a bus track takes .track() options and a mono channel', () => {
        const { patch } = runPatch(
            `fx$2m: $bus((mix) => mix.lpf('c5')).track({ gain: 3 })
             dry: $saw('c3').track({ sends: fx })`,
        );
        const fx = (
            patch.vuMeters as unknown as {
                key: string;
                channels: number;
                baseChannel: number;
                gain: number;
            }[]
        ).find((m) => m.key === 'fx');
        expect(fx).toMatchObject({
            baseChannel: 2,
            channels: 1,
            gain: { value: 3 },
        });
    });

    test.each([
        ['held in a const', 'const b = $bus()\nverb: b'],
        [
            'held in a const, as a track',
            'const b = $bus()\nverb: b.track({ gain: 2 })',
        ],
        [
            'returned by a function',
            'const mk = function () { return $bus() }\nverb: mk()',
        ],
        ['returned by an arrow', 'const mk = () => $bus()\nverb: mk()'],
        ['chosen by a condition', 'verb: true ? $bus() : $bus()'],
    ])('a bus %s is a bus track', (_, source) => {
        const { patch } = runPatch(
            `${source}\ndry: $saw('c3').track({ sends: verb })`,
        );
        expect(vuLabels(patch)).toEqual(['verb', 'dry']);
    });

    test.each([
        ['made under another name', 'const make = $bus\nverb: make()'],
        [
            'held in an object property',
            'const box = { b: $bus() }\nverb: box.b',
        ],
        ['passed through a function', 'const id = (x) => x\nverb: id($bus())'],
        ['chosen against a signal', "verb: true ? $bus() : $saw('c3')"],
    ])('a bus %s is refused', (_, source) => {
        expect(() => runPatch(source)).toThrow(BUS_UNSEEN);
    });

    test('a bus under a type assertion is a bus track', () => {
        const { patch } = runPatch(
            `verb: $bus((mix) => mix.lpf('1000hz')) satisfies Bus
             dry: $saw('c3').track({ sends: verb })`,
        );
        expect(vuLabels(patch)).toEqual(['verb', 'dry']);
    });

    test("a bus name has the bus's controls but no audio", () => {
        const { patch } = runPatch(`verb: $bus((mix) => mix.lpf('c5'))
                 dry: $saw('c3').amp(verb.active).gain(verb.level).track({ sends: verb })`);
        expect(params(patch, '$amp').factor).toEqual([cable('__vuMute_verb')]);
        expect(params(patch, '$gain').level).toEqual([cable('__vuGain_verb')]);
        // Every track sends to every bus, so reading one would loop back.
        expect(() =>
            runPatch(`verb: $bus((mix) => mix.lpf('c5'))
                 dry: $saw('c3').track({ sends: verb })
                 follow: $sine('c4').amp($motionFollower(verb))`),
        ).toThrow(/verb is a bus, so its audio can't be used here \(line 3\)/);
        expect(() =>
            runPatch(`verb: $bus((mix) => mix.lpf('c5'))
                 wet: $trackTap('verb').hpf('c3')`),
        ).toThrow(/verb is a bus, so its audio can't be used here/);
    });

    test('a bus nothing sends to is silent', () => {
        const { patch } = runPatch(`fx: $bus((mix) => mix.lpf('c5'))`);
        expect(vuLabels(patch)).toEqual(['fx']);
    });

    test('a bus is not a signal', () => {
        expect(() => runPatch(`fx: $lpf($bus(), 'c5')`)).toThrow(
            '$lpf at line 1: missing required parameter `type`',
        );
        expect(() => runPatch(`fx: $bus().lpf('c5')`)).toThrow(
            '$bus(...).lpf is not a function (line 1)',
        );
    });

    test('its track plays whatever signal the function returns', () => {
        const { patch } = runPatch(`low: $bus((mix) => mix.xover()._low)
                 ranged: $bus((mix) => mix.reverb().range(0, 1, -5, 5))
                 list: $bus((mix) => [mix.plate(), mix.lpf('c5')])
                 dry: $saw('c3').track({ sends: [low, ranged, list] })`);
        expect(played(patch, 'low')).toEqual([cable('low/$xover-1', 'low')]);
        expect(played(patch, 'ranged')).toEqual([cable('ranged/$remap-1')]);
        expect(params(patch, '$remap').input).toEqual([
            cable('ranged/$reverb-1'),
        ]);
        expect(played(patch, 'list')).toEqual([
            cable('list/$plate-1'),
            cable('list/$lpf-1', '12db'),
        ]);
    });

    test('a second track name in a pair is a send, not a level', () => {
        expect(() =>
            runPatch(`verb: $bus((mix) => mix.plate())
                 lead: $sine('c4')
                 dry: $saw('c3').track({ sends: [verb, lead] })`),
        ).toThrow(/sends cannot reach lead, which is not a bus \(line 3\)\./);
        expect(() =>
            runPatch(`\nout: $sine('c4').track({ sends: 2 })`),
        ).toThrow(
            /sends takes a bus track's name, a \[name, level\] pair, or an array of them \(line 2\)$/,
        );
        expect(() =>
            runPatch(`verb: $bus((mix) => mix.plate())
                 lead: $sine('c4')
                 dry: $saw('c3').track({ sends: [verb, $c(lead)] })`),
        ).not.toThrow();
    });

    test('a bus cannot send to another bus', () => {
        expect(() =>
            runPatch(`a: $bus()
                 b: $bus().track({ sends: a })`),
        ).toThrow(/a bus cannot send to another bus/);
    });

    test('a bus cannot be soloed', () => {
        expect(() => runPatch(`S_fx: $bus()`)).toThrow(
            /a bus cannot be soloed/,
        );
        expect(() => runPatch(`_S_fx: $bus((mix) => mix.lpf('c5'))`)).toThrow(
            /a bus cannot be soloed/,
        );
    });

    test('a bus strip carries its own mute, which the engine gates it by', () => {
        const strip = (source: string, key: string) =>
            runPatch(source).patch.mixer?.strips.find((s) => s.key === key);
        const patch = (fx: string) =>
            `${fx}fx: $bus((mix) => mix.lpf('c5'))
             S_lead: $saw('c3').track({ sends: fx })
             bass: $saw('c2')`;
        expect(strip(patch(''), 'fx')).toMatchObject({
            kind: 'bus',
            mute: false,
            muteModuleId: '__vuMute_fx',
            solo: false,
        });
        expect(strip(patch('_'), 'fx')).toMatchObject({ mute: true });
        expect(strip(patch(''), 'lead')).toMatchObject({ solo: true });
    });

    test('$bus takes a function that returns a signal', () => {
        expect(() => runPatch(`fx: $bus(1)`)).toThrow(
            /\$bus takes a function that processes its mix/,
        );
        expect(() => runPatch(`fx: $bus(() => {})`)).toThrow(
            /the function given to \$bus returns nothing/,
        );
    });
});

describe('no track reads a bus', () => {
    // Every track sends to every bus, so reading one would feed it back.
    test.each([
        [
            'a mix kept from its function',
            `const box: { mix?: any } = {}
             verb: $bus((m) => (box.mix = m))
             wet: $saw('c3').lpf(box.mix)`,
            /track wet uses the audio of bus verb \(line 3\)/,
        ],
        [
            "a mix driving a track's gain",
            `const box: { mix?: any } = {}
             verb: $bus((m) => (box.mix = m))
             duck: $saw('c3').track({ gain: $motionFollower(box.mix) })`,
            /track duck uses the audio of bus verb/,
        ],
        [
            "a group's function",
            `const box: { mix?: any } = {}
             verb: $bus((m) => (box.mix = m))
             drums: $group((sum) => sum.amp($motionFollower(box.mix)))
             kick$drums: $sine('c1')`,
            /track drums uses the audio of bus verb/,
        ],
    ])('%s is an error', (_, patch, error) => {
        expect(() => runPatch(patch)).toThrow(error);
    });

    test("a bus's own function and another bus may read its mix", () => {
        const { patch } = runPatch(`const box: { mix?: any } = {}
                 verb: $bus((m) => (box.mix = m).plate().lpf(m))
                 echo: $bus((m) => m.amp($motionFollower(box.mix)))
                 lead: $saw('c3').track({ sends: [verb, echo] })`);
        const verbMix = params(patch, '$plate').input;
        expect(params(patch, '$lpf').cutoff).toEqual(verbMix);
        expect(params(patch, '$motionFollower').input).toEqual(verbMix);
        expect(params(patch, '$amp').factor).toEqual([
            cable('echo/$motionFollower-1', 'both'),
        ]);
    });
});
