/**
 * Track labels at run time: a top-level `name: expr` becomes a mixer track
 * with its mute/solo state and channels read off the label, `.track()` sets
 * its mix, and the label's name reads as the track for the rest of the patch.
 */

import { describe, expect, test } from 'vitest';
import type { PatchGraph } from '@modular/core';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import { busSends } from './busSends';
import { runPatch } from './runPatch';

function meters(patch: PatchGraph): VuMeterDef[] {
    return (patch.vuMeters as unknown as VuMeterDef[]).filter((m) => !m.main);
}

/** Track `key`'s mixer strip flags, which the engine gates it from. */
function flagsOf(patch: PatchGraph, key: string) {
    const strip = patch.mixer?.strips.find((s) => s.key === key);
    expect(strip, `strip ${key} should exist`).toBeDefined();
    return { mute: strip!.mute, solo: strip!.solo };
}

describe('track labels', () => {
    test('a label declares a stereo track on channel 0', () => {
        const { patch } = runPatch(`lead: $sine('c4')`);
        expect(meters(patch)).toEqual([
            expect.objectContaining({
                baseChannel: 0,
                channels: 2,
                key: 'lead',
                label: 'lead',
                mute: false,
                solo: false,
                sourceLocation: { column: 1, line: 1, offset: 0 },
            }),
        ]);
    });

    test('the suffix sets the stereo base channel or the mono channel', () => {
        const { patch } = runPatch(`
pad$2: $sine('c4')
click$5m: $noise()
`);
        expect(meters(patch)).toMatchObject([
            { baseChannel: 2, channels: 2, key: 'pad' },
            { baseChannel: 5, channels: 1, key: 'click' },
        ]);
    });

    test('underscores in the name show as spaces in the mixer', () => {
        const { patch } = runPatch(`bass_line: $saw('c2')`);
        expect(meters(patch)[0]).toMatchObject({
            key: 'bass_line',
            label: 'bass line',
        });
    });

    test('_ mutes a track and s_ or S_ solos it', () => {
        const { patch } = runPatch(`
_a: $sine('c4')
s_b: $sine('e4')
S_c: $sine('g4')
d: $sine('b4')
`);
        expect(meters(patch)).toMatchObject([
            { key: 'a', mute: true, solo: false },
            { key: 'b', mute: false, solo: true },
            { key: 'c', mute: false, solo: true },
            { key: 'd', mute: false, solo: false },
        ]);
        expect(flagsOf(patch, 'a')).toEqual({ mute: true, solo: false });
        expect(flagsOf(patch, 'b')).toEqual({ mute: false, solo: true });
        expect(flagsOf(patch, 'c')).toEqual({ mute: false, solo: true });
        expect(flagsOf(patch, 'd')).toEqual({ mute: false, solo: false });
    });

    test('a track both muted and soloed plays, as a soloed track does', () => {
        const { patch } = runPatch(`
S__a: $sine('c4')
_S_b: $sine('e4')
c: $sine('g4')
`);
        expect(meters(patch)).toMatchObject([
            { key: 'a', mute: true, solo: true },
            { key: 'b', mute: true, solo: true },
            { key: 'c', mute: false, solo: false },
        ]);
        expect(flagsOf(patch, 'a')).toEqual({ mute: true, solo: true });
        expect(flagsOf(patch, 'b')).toEqual({ mute: true, solo: true });
        expect(flagsOf(patch, 'c')).toEqual({ mute: false, solo: false });
    });

    test('muting keeps the hidden module ids, which follow the name', () => {
        const ids = (source: string) =>
            runPatch(source)
                .patch.modules.map((m) => m.id)
                .filter((id) => id.startsWith('__vu'))
                .sort();
        expect(ids(`_lead: $sine('c4')`)).toEqual(ids(`lead: $sine('c4')`));
    });

    test('a const binding is not heard', () => {
        const { patch } = runPatch(`const x = $sine('c4')`);
        expect(meters(patch)).toEqual([]);
    });

    test('.track sets gain, pan and spread', () => {
        const { patch } = runPatch(
            `lead: $sine(['c4', 'e4']).track({ gain: 3, pan: -2, spread: 1 })`,
        );
        expect(meters(patch)[0]).toMatchObject({
            gain: { value: 3 },
            pan: { value: -2 },
        });
        const pan = patch.modules.find((m) => m.moduleType === '$pan');
        expect(pan?.params.spread).toBe(1);
    });

    test.each([
        `const _ = $sine('c4').track({ gain: 3 })`,
        `const lead = $sine('c4').track()\nlead: lead`,
        `const mk = () => $sine('c4').track()\nlead: mk()`,
        `lead: true ? $sine('c4').track() : $sine('c5').track()`,
    ])(".track goes only on a track's whole value: %j", (source) => {
        expect(() => runPatch(source)).toThrow(/only on a track's whole value/);
    });

    test('.track rejects options the label sets', () => {
        expect(() => runPatch(`a: $sine('c4').track({ mute: true })`)).toThrow(
            /no `mute` option/,
        );
    });

    test.each([
        '3',
        '[]',
        `$sine('c4')`,
        '$bus()',
        '$group()',
        `$sine('c4')['track']({})`,
        '$v.osc(1)',
        `$v.osc(1)['track']()`,
    ])('.track rejects %s in place of the options', (value) => {
        expect(() => runPatch(`a: $sine('c4').track(${value})`)).toThrow(
            /\.track takes an options object/,
        );
    });

    test.each(['Object.create({ pan: 1 })', 'new (class { pan = 1 })()'])(
        '.track takes the options in %s',
        (options) => {
            const strip = (given: string) =>
                runPatch(`a: $sine('c4').track(${given})`).patch;
            expect(strip(options)).toEqual(strip('{ pan: 1 }'));
        },
    );

    test('a mono track takes no pan', () => {
        expect(() => runPatch(`a$0m: $sine('c4').track({ pan: 1 })`)).toThrow(
            /mono/,
        );
    });

    test('.track().scope() scopes the mixdown and returns the track', () => {
        const { patch } = runPatch(
            `lead: $sine(['c4', 'e4']).track({ pan: 1 }).scope().scope()`,
        );
        expect(patch.scopes).toHaveLength(2);
        expect(patch.scopes[0].lanes[0]).toMatchObject({
            moduleId: '__vuTap_lead',
        });
    });

    test('labels keep every call site where the patch wrote it', () => {
        const { patch } = runPatch(`lead: $sine('c4').scope()
bass$2: $saw('c2').scope()`);
        expect(
            patch.scopes.map(
                (s) => (s as { sourceLocation?: unknown }).sourceLocation,
            ),
        ).toMatchObject([
            { column: 19, line: 1 },
            { column: 20, line: 2 },
        ]);
    });
});

describe('track label errors', () => {
    test.each([
        ['__x: 1', /not a track label/],
        ['a-b: 1', /Unexpected token `:`/],
        ['x$63: 1', /channel must be 0-62/],
        ['function f() { inner: 1 }', /top level/],
        ['a: { }', /a track label goes before/],
        ['a: undefined', /track a must be/],
        ['a: 1, 2', /one expression/],
        ['a: 1\na$2: 2', /already a track named a/],
        ['const a = 1\na: 2', /already declared/],
        ['Math: 1', /DSL global/],
        ['S_s_x: 1', /cannot start with s_/],
        ['_S_S_x: 1', /cannot start with s_/],
        ['arguments: 1', /cannot name a track/],
        ['let: 1', /cannot name a track/],
        ['$sine: 1', /not a track label/],
        ['console: 1', /DSL global/],
    ])('%s', (source, message) => {
        expect(() => runPatch(source)).toThrow(message);
    });

    test('a loop variable does not take a track name', () => {
        expect(() =>
            runPatch(
                `const _ = (() => { for (let i = 0; i < 2; i++) { $sine('c3') } })()\ni: $saw('c3')`,
            ),
        ).not.toThrow();
    });

    test('errors name the line', () => {
        expect(() => runPatch(`a: $sine('c4')\n__b: 1`)).toThrow(/line 2/);
    });
});

describe('track bindings', () => {
    const cable = (id: string) => ({
        lane: 0,
        module: id,
        port: 'output',
        type: 'cable',
    });

    /** Whether some `$amp` of the patch is scaled by kick's final signal:
     *  its tap after the mute gate. */
    const ampedByKick = (patch: PatchGraph) => {
        const kickGate = patch.modules.find(
            (m) =>
                m.moduleType === '_trackGate' &&
                JSON.stringify(m.params.input) ===
                    JSON.stringify([cable('__vuTap_kick')]),
        )!;
        return patch.modules.some(
            (m) =>
                m.moduleType === '$amp' &&
                JSON.stringify(m.params.factor) ===
                    JSON.stringify([cable(kickGate.id)]),
        );
    };

    test("a track's name reads as its final signal", () => {
        const { patch } = runPatch(`
kick: $sine('c1')
bass: $saw('c2').amp(kick)
`);
        expect(ampedByKick(patch)).toBe(true);
    });

    test('a name can be read before its label', () => {
        const { patch } = runPatch(`
bass: $saw('c2').amp(kick)
kick: $sine('c1')
`);
        expect(ampedByKick(patch)).toBe(true);
    });

    test("a bus track's name takes sends", () => {
        const { patch } = runPatch(`
verb: $bus((mix) => mix.lpf('c5')).track({ gain: 3 })
lead: $saw('c3').track({ sends: [verb, 2] })
`);
        expect(busSends(patch, 0)).toEqual(['lead@2']);
    });

    test('a send reaches a bus whose label comes later', () => {
        const { patch } = runPatch(`
lead: $saw('c3').track({ sends: [verb, 2] })
verb: $bus((mix) => mix.lpf('c5'))
`);
        expect(busSends(patch, 0)).toEqual(['lead@2']);
    });

    test('a send to a later track that is not a bus is an error', () => {
        expect(() =>
            runPatch(`
lead: $saw('c3').track({ sends: kick })
kick: $sine('c1')
`),
        ).toThrow(/is not a bus/);
    });

    test('a name cannot be assigned', () => {
        expect(() =>
            runPatch(`kick: $sine('c1')\nconst _ = (kick = 1)`),
        ).toThrow(
            'track kick is bound by its label and cannot be assigned (line 2)',
        );
    });
});
