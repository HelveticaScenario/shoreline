import { describe, expect, test } from 'vitest';
import { setUpDiagnostics } from './diagnosticsHarness';

const { found } = setUpDiagnostics();

const SOLOED = 'x is a bus, and a bus cannot be soloed';
const NOT_A_GROUP =
    'x is not a group. A group is a track whose value is $group()';

describe('what kind of track a signal makes', () => {
    /** What is wrong with playing into `x`, and with soloing it. */
    async function problemsOf(signal: string, before = '') {
        return [
            ...(await found(`${before}\nx: ${signal}\nkick$x: $saw(1)`)),
            ...(await found(`${before}\nS_x: ${signal}`)),
        ].map(([, , message]) => message);
    }

    test.each([
        ['$group()', ''],
        ['$group((mix) => mix.lpf(1))', ''],
        ['$group().track({ gain: 2 })', ''],
        ['make()', 'const make = () => $group((mix) => mix.gain(1))'],
    ])('a group: %s %s', async (signal, before) => {
        expect(await problemsOf(signal, before)).toEqual([]);
    });

    test.each([
        ['$bus()', ''],
        ['$bus((mix) => mix.plate())', ''],
        ['$bus().track({ gain: 2 })', ''],
        // Its own name in its signal.
        ['$bus((mix) => mix.plate().wet(x.level))', ''],
        ['b', 'const b = $bus()'],
        ['true as boolean ? $bus() : $bus((mix) => mix.plate())', ''],
    ])('a bus: %s %s', async (signal, before) => {
        expect(await problemsOf(signal, before)).toEqual([NOT_A_GROUP, SOLOED]);
    });

    test.each([
        ['$saw(1)', ''],
        ['[$saw(1), $sine(2)]', ''],
        ['$`c e`', ''],
        ['a', 'const a = $saw(1)'],
        // A track that is itself a signal.
        ['other', 'other: $saw(1)'],
    ])('a plain track: %s %s', async (signal, before) => {
        expect(await problemsOf(signal, before)).toEqual([NOT_A_GROUP]);
    });

    test.each([['$bus()', 'const $bus = (x?: unknown) => $saw(1)']])(
        'a plain track, where $bus is not the global: %s %s',
        async (signal, before) => {
            const problems = await problemsOf(signal, before);
            expect(problems).toContain(NOT_A_GROUP);
            expect(problems).not.toContain(SOLOED);
        },
    );

    test.each([
        ['a', 'const a: any = 1'],
        ['JSON.parse("1")', ''],
    ])('not known, which is no error: %s %s', async (signal, before) => {
        expect(await problemsOf(signal, before)).toEqual([]);
    });
});

describe("a picture's label", () => {
    test.each([
        ['kick$pics: $saw(1)\npics: $v.group()', 'pics'],
        ['pic$bass: $v.osc(1)\nbass: $saw(1)', 'bass'],
        ['pic$bass: $v.oscc(1).hue(1)\nbass: $saw(1)', 'bass', 'oscc'],
        ['pic: $v.osc(1)\nkick$pic: $saw(1)', 'pic'],
        ['a: $v.osc(1)\nb: a\nkick$b: $saw(1)', 'b'],
        ['a: $v.osc(1)\nb$16: a', '16'],
        ['pic: $v.osc(1)\nverb$pic: $bus()', 'pic'],
        ['pic$16: $v.osc(1)', '16'],
    ])('has one error for its end: %j', async (patch, ...texts) => {
        const errors = (await found(patch)).map(([, text]) => text);
        expect(errors.toSorted()).toEqual(texts.toSorted());
    });

    test('can end in the number of a picture', async () => {
        const patch = 'a: $v.osc(1)\nb$15: a\nshow: $v.src(15)';
        expect(await found(patch)).toEqual([]);
    });

    test('can be soloed and muted', async () => {
        expect(await found('S_a: $v.osc(1)\n_b: $v.osc(2)')).toEqual([]);
    });
});
