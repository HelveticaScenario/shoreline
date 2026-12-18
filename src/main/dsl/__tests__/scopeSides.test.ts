/**
 * A scope draws both sides of each lane that may be stereo.
 */

import { describe, expect, test } from 'vitest';
import { runPatch } from './runPatch';

describe('scopes', () => {
    /** Each scope lane of `source` as `lane:side`. */
    function traces(source: string): string[] {
        return runPatch(source).patch.scopes[0].lanes.map(
            (lane) => `${lane.lane}:${lane.side ?? 0}`,
        );
    }

    test('a stereo lane draws both sides', () => {
        expect(traces(`out: $stereo($saw('c3'), $saw('g3')).scope()`)).toEqual([
            '0:0',
            '0:1',
        ]);
    });

    test('a buffer reader draws what its buffer records', () => {
        expect(
            traces(
                `out: $delayRead($buffer($stereo($saw('c3'), $saw('g3')), 1), 0.1).scope()`,
            ),
        ).toEqual(['0:0', '0:1']);
    });

    test('a deferred lane draws what it was set to', () => {
        expect(
            traces(
                `out: (() => { const d = $deferred(); d.scope(); d.set($saw('c3')); return d })()`,
            ),
        ).toEqual(['0:0']);
        expect(
            traces(
                `out: (() => { const d = $deferred(); d.scope(); d.set($stereo($saw('c3'), $saw('g3'))); return d })()`,
            ),
        ).toEqual(['0:0', '0:1']);
    });

    test("a stereo module's mono output draws one trace", () => {
        expect(traces(`out: $enosc('c3')._low.scope()`)).toEqual(['0:0']);
        expect(traces(`out: $enosc('c3').scope()`)).toEqual(['0:0', '0:1']);
        expect(
            traces(
                `out: (() => { const d = $deferred(); d.scope(); d.set($enosc('c3')._low); return d })()`,
            ),
        ).toEqual(['0:0']);
    });

    test('a mono lane draws one', () => {
        expect(traces(`out: $saw(['c3', 'e3']).scope()`)).toEqual([
            '0:0',
            '1:0',
        ]);
    });
});
