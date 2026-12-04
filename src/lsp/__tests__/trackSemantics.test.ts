import { describe, expect, test } from 'vitest';
import { setUpDiagnostics } from './diagnosticsHarness';

const { found } = setUpDiagnostics();

const SOLOED = 'x is a bus, and a bus cannot be soloed';
const NOT_A_GROUP =
    'x is not a group. A group is a track whose signal is $group() or methods chained on it';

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
        ['$group().lpf(1)', ''],
        ['g', 'const g = $group()'],
        ['make()', 'const make = () => $group().gain(1)'],
        ['true as boolean ? $group() : $group().lpf(1)', ''],
    ])('a group: %s %s', async (signal, before) => {
        expect(await problemsOf(signal, before)).toEqual([]);
    });

    test.each([
        ['$bus()', ''],
        ['$bus().plate()', ''],
        ['b', 'const b = $bus()'],
        ['make()', 'const make = () => $bus().plate()'],
        ['true as boolean ? $bus() : $bus().plate()', ''],
        // Its own name in its signal.
        ['$bus().plate().wet(x.level)', ''],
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

    test.each([
        ['a', 'declare const a: any'],
        ['JSON.parse("1")', ''],
    ])('not known, which is no error: %s %s', async (signal, before) => {
        expect(await problemsOf(signal, before)).toEqual([]);
    });
});

test.each(['parseInt', 'NaN'])(
    'a track cannot take the name %s',
    async (name) => {
        expect(await found(`${name}: $saw(1)`)).toEqual([
            [
                'SL2001',
                name,
                `${name} is already taken, so this track label cannot bind it`,
            ],
        ]);
    },
);
