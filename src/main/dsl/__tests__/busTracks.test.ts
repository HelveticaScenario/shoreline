/**
 * `$bus()` is the mix of what tracks send to it: a signal to chain on. The
 * track rooted at it is the bus's track, which sends reach by its name.
 */

import { describe, expect, test } from 'vitest';
import { runPatch } from './runPatch';

function vuLabels(patch: ReturnType<typeof runPatch>['patch']): string[] {
    const meters = patch.vuMeters as unknown as { key: string }[];
    return meters.map((m) => m.key).filter((k) => k !== '__main__');
}

describe('$bus tracks', () => {
    test('a track chained from $bus() plays what is sent to it', () => {
        const { patch } = runPatch(
            `fx: $bus().lpf('1000hz')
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
            `fx$2m: $bus().lpf('c5').track({ gain: 3 })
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

    test('a bus held in a const is a bus once labelled', () => {
        const { patch } = runPatch(`const b = $bus()
                               verb: b.lpf('1000hz').wet(2)
                               dry: $saw('c3').track({ sends: verb })`);
        expect(vuLabels(patch)).toEqual(['verb', 'dry']);
    });

    test('pipe and pipeMix keep a chain rooted at its bus', () => {
        expect(() =>
            runPatch(`a: $bus().pipe((s) => s.lpf('c5'))
                 b: $bus().pipeMix((s) => s.lpf('c5'), 2)
                 dry: $saw('c3').track({ sends: [a, b] })`),
        ).not.toThrow();
    });

    test("a bus name has the bus's controls but no audio", () => {
        expect(() =>
            runPatch(`verb: $bus().lpf('c5')
                 dry: $saw('c3').amp(verb.active).gain(verb.level).track({ sends: verb })`),
        ).not.toThrow();
        // Every track sends to every bus, so reading one would loop back.
        expect(() =>
            runPatch(`verb: $bus().lpf('c5')
                 dry: $saw('c3').track({ sends: verb })
                 follow: $sine('c4').amp($motionFollower(verb))`),
        ).toThrow(/verb is a bus, so its audio can't be used here \(line 3\)/);
        expect(() =>
            runPatch(`verb: $bus().lpf('c5')
                 wet: $trackTap('verb').hpf('c3')`),
        ).toThrow(/verb is a bus, so its audio can't be used here/);
    });

    test('a bus nothing sends to is silent', () => {
        const { patch } = runPatch(`fx: $bus().lpf('c5')`);
        expect(vuLabels(patch)).toEqual(['fx']);
    });

    test.each([
        ['a first argument', "$lpf($bus(), 'c5')"],
        ['a later argument', "$lpf($saw('c3'), $bus())"],
        ['an option', "$saw('c3', { phaseOffset: $bus() })"],
        ['a list item', "$mix([$saw('c3'), $bus()])"],
        ['a nested module', "$saw('c3', { fm: $sine($bus()) })"],
        ['a chain argument', "$saw('c3').lpf($bus())"],
        ['a const', "$lpf(b, 'c5')"],
        ['concat', "$saw('c3').lpf('c5').concat($bus())"],
        ['a lane list', "$c($saw('c3'), $bus())"],
        ['a built module', "$delay($saw('c3'), $bus())"],
        ['the same bus twice', '$mix([b, b.plate()])'],
    ])('a signal built from a bus through %s is the bus', (_, value) => {
        expect(() =>
            runPatch(`const b = $bus()
                 fx: ${value}
                 dry: $saw('c3').track({ sends: fx })`),
        ).not.toThrow();
    });

    test.each([
        [
            'two buses',
            '$mix([$bus(), $bus()])',
            /\$mix takes signals from two buses/,
        ],
        [
            'two groups',
            '$saw($group(), { fm: $group() })',
            /\$saw takes signals from two groups/,
        ],
        [
            'a chain on another bus',
            '$bus().lpf($bus())',
            /\$lpf takes signals from two buses/,
        ],
        [
            'a method on another bus',
            '$bus().pipeMix((s) => s, $bus())',
            /\.pipeMix\(\) takes signals from two buses/,
        ],
        [
            'a built module',
            '$delay($bus(), $group())',
            /\$delay takes signals from a bus and a group/,
        ],
    ])('a signal built from %s is an error', (_, value, error) => {
        expect(() => runPatch(`fx: ${value}`)).toThrow(error);
    });

    test('a ranged chain result is still rooted at its bus', () => {
        expect(() =>
            runPatch(`verb: $bus().reverb()
                 dry: $saw('c3').track({ sends: verb })`),
        ).not.toThrow();
    });

    test.each([
        ['range with an input range', "$bus().lpf('c5').range(0, 1, -5, 5)"],
        ['range from a known range', '$bus().reverb().range(0, 1)'],
        ['pipe', '$bus().pipe((s) => s.plate())'],
        [
            'pipe over a list',
            "$bus().pipe((s, cut) => s.lpf(cut), ['200hz', '2000hz'])",
        ],
        ['pipeMix', '$bus().pipeMix((s) => s.plate())'],
        ['wet', '$bus().plate().wet(2)'],
        ['slice', '$bus().plate().slice(0, 1)'],
        ['concat', "$bus().plate().concat($sine('c3'))"],
        ['scope', '$bus().plate().scope()'],
    ])('a bus chained through %s is still the bus', (_, chain) => {
        expect(() =>
            runPatch(`verb: ${chain}
                 dry: $saw('c3').track({ sends: verb })`),
        ).not.toThrow();
    });

    test('a chained module with several outputs stays the bus, whole or by output', () => {
        expect(() =>
            runPatch(`low: $bus().xover()._low
                 dark: $bus().lpf('c5')
                 steep: $bus().lpf('c5')._24db.plate()
                 dry: $saw('c3').track({ sends: [low, dark, steep] })`),
        ).not.toThrow();
    });

    test('a second track name in a pair is a send, not a level', () => {
        expect(() =>
            runPatch(`verb: $bus().plate()
                 lead: $sine('c4')
                 dry: $saw('c3').track({ sends: [verb, lead] })`),
        ).toThrow(/sends cannot reach lead, which is not a bus \(line 3\)\./);
        expect(() =>
            runPatch(`\nout: $sine('c4').track({ sends: 2 })`),
        ).toThrow(
            /sends takes a bus track's name, a \[name, level\] pair, or an array of them \(line 2\)$/,
        );
        expect(() =>
            runPatch(`verb: $bus().plate()
                 lead: $sine('c4')
                 dry: $saw('c3').track({ sends: [verb, $c(lead)] })`),
        ).not.toThrow();
    });

    test('a bus has one track', () => {
        expect(() =>
            runPatch(`const b = $bus()
                 one: b.lpf('c5')
                 two: b.hpf('c3')`),
        ).toThrow(/a bus has one track/);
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
        expect(() => runPatch(`_S_fx: $bus().lpf('c5')`)).toThrow(
            /a bus cannot be soloed/,
        );
    });

    test("a bus plays through other tracks' solos, unless muted", () => {
        const gate = (source: string, key: string) =>
            runPatch(source).patch.modules.find(
                (m) => m.id === `__vuMute_${key}`,
            )!.params.value;
        const patch = (fx: string) =>
            `${fx}fx: $bus().lpf('c5')
             S_lead: $saw('c3').track({ sends: fx })
             bass: $saw('c2')`;
        expect(gate(patch(''), 'fx')).toBe(5);
        expect(gate(patch(''), 'bass')).toBe(0);
        expect(gate(patch('_'), 'fx')).toBe(0);
    });

    test('$bus takes no callback', () => {
        expect(() => runPatch(`fx: $bus((m) => m)`)).toThrow(
            /takes no arguments/,
        );
    });
});

describe('no track reads a bus', () => {
    // Every track sends to every bus, so reading one would feed it back.
    test.each([
        [
            'a bus held in a const',
            `const v = $bus()
             verb: v.lpf('c6')
             wet: $saw('c3').lpf(v)`,
            /track wet plays the \$bus that track verb plays/,
        ],
        [
            'a bus passed through a helper',
            `const v = $bus()
             const thru = (s) => [s][0]
             verb: v.plate()
             wet: $c(thru(v)).hpf('c3')`,
            /track wet plays the \$bus that track verb plays/,
        ],
        [
            "a bus driving a track's gain",
            `const v = $bus()
             verb: v
             duck: $saw('c3').track({ gain: $motionFollower(v) })`,
            /track duck uses the audio of bus verb/,
        ],
        [
            "a group's own chain",
            `const v = $bus()
             verb: v
             drums: $group().amp($motionFollower(v))
             kick$drums: $sine('c1')`,
            /\$amp takes signals from a bus and a group/,
        ],
    ])('%s is an error', (_, patch, error) => {
        expect(() => runPatch(patch)).toThrow(error);
    });

    test("a bus's own chain may read it", () => {
        expect(() =>
            runPatch(`const v = $bus()
                 verb: v.plate().lpf(v)
                 lead: $saw('c3').track({ sends: verb })`),
        ).not.toThrow();
    });
});
