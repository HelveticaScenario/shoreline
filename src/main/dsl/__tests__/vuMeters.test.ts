/**
 * Tests for the VU meter output stage: tracks' mute, solo, gain and pan, the
 * compiled gate chain (__vuTap → a _trackGate driven by a __vuMute
 * $signal), and the `patch.vuMeters`
 * entries the renderer panel consumes.
 */

import { describe, expect, test } from 'vitest';
import type { ModuleSpec, PatchGraph } from '@modular/core';
import {
    DEFAULT_OUTPUT_GAIN,
    type VuMeterDef,
} from '../../../shared/dsl/vuMeterTypes';
import { runPatch } from './runPatch';

function execPatch(source: string): PatchGraph {
    return runPatch(source).patch;
}

function vuMeters(patch: PatchGraph): VuMeterDef[] {
    return patch.vuMeters as unknown as VuMeterDef[];
}

function moduleById(patch: PatchGraph, id: string): ModuleSpec {
    const module = patch.modules.find((m) => m.id === id);
    expect(module, `module ${id} should exist`).toBeDefined();
    return module!;
}

describe('vuMeters emission', () => {
    test('a `.track()` the code does not show is told from one it does', () => {
        const patch = execPatch(`
            const track = 'track'
            plain: $sine('c4')
            own: $sine('c4').track({ gain: 4 })
            unseen: $sine('c4')[track]({ gain: 4 })
        `);
        expect(
            vuMeters(patch)
                .filter(({ main }) => !main)
                .map(({ fromTrack, key }) => [key, fromTrack]),
        ).toEqual([
            ['plain', false],
            ['own', false],
            ['unseen', true],
        ]);
    });

    test('labeled stereo and mono outs emit specs in source order', () => {
        const patch = execPatch(`
            lead$2: $sine('c4')
            bass$0m: $saw('c2')
        `);
        const meters = vuMeters(patch);
        expect(meters).toHaveLength(3);

        expect(meters[0]).toMatchObject({
            baseChannel: 2,
            channels: 2,
            key: 'lead',
            label: 'lead',
            moduleId: '__vuTap_lead',
            mute: false,
            muteModuleId: '__vuMute_lead',
            portName: 'output',
            solo: false,
        });
        expect(meters[1]).toMatchObject({
            baseChannel: 0,
            channels: 1,
            key: 'bass',
            label: 'bass',
            moduleId: '__vuTap_bass',
            muteModuleId: '__vuMute_bass',
        });
        // Source order wins even though compilation is channel-sorted (the
        // bass group compiles first as channel 0 < 2); the end-of-chain
        // master meter always comes last.
        expect(meters.map((m) => m.key)).toEqual(['lead', 'bass', '__main__']);
    });

    test('the end-of-chain master meter taps ROOT_OUTPUT', () => {
        const patch = execPatch(`out: $sine('c4')`);
        const meters = vuMeters(patch);
        const main = meters[meters.length - 1];
        expect(main).toMatchObject({
            channels: 2,
            gain: {
                locked: false,
                moduleId: '__vuGain_main',
                value: DEFAULT_OUTPUT_GAIN,
            },
            key: '__main__',
            label: 'Main',
            main: true,
            moduleId: 'ROOT_OUTPUT',
            pan: null,
            portName: 'output',
        });
        expect(main.muteModuleId).toBeUndefined();
        // The lifted main gain seeds the builder's output-gain default.
        expect(moduleById(patch, '__vuGain_main').params.value).toBe(
            DEFAULT_OUTPUT_GAIN,
        );
    });

    test('$setMainGain seeds the lifted main gain', () => {
        const patch = execPatch(`
            $setMainGain(4)
            out: $sine('c4')
        `);
        expect(moduleById(patch, '__vuGain_main').params.value).toBe(4);
        const meters = vuMeters(patch);
        expect(meters[meters.length - 1].gain.value).toBe(4);
    });

    test('a signal-valued output gain locks the master fader', () => {
        const patch = execPatch(`
            $setMainGain($sine('0.1hz').range(0, 5))
            out: $sine('c4')
        `);
        const meters = vuMeters(patch);
        const main = meters[meters.length - 1];
        expect(main.gain).toEqual({
            locked: true,
            moduleId: null,
            sourceIndex: 0,
            value: null,
        });
        expect(main.controlSources).toHaveLength(1);
        expect(patch.modules.some((m) => m.id === '__vuGain_main')).toBe(false);
    });

    test("a track's hidden ids follow its name and stay explicit", () => {
        const patch = execPatch(`
            lead: $sine('c4')
            _bass$0m: $saw('c2')
        `);
        const meters = vuMeters(patch);
        expect(meters.map((m) => m.key)).toEqual(['lead', 'bass', '__main__']);
        expect(meters[1].moduleId).toBe('__vuTap_bass');
        expect(meters[1].muteModuleId).toBe('__vuMute_bass');
        // A track's name is stable identity, so its controls keep their
        // state across a swap.
        expect(moduleById(patch, '__vuMute_bass').idIsExplicit).toBe(true);
        expect(
            moduleById(patch, '__vuGain_lead').skipStateTransfer,
        ).toBeUndefined();
        expect(
            moduleById(patch, '__vuPan_lead').skipStateTransfer,
        ).toBeUndefined();
    });

    test('names are sanitized into module ids', () => {
        const patch = execPatch(`café: $sine('c4')`);
        const meters = vuMeters(patch);
        expect(meters[0].key).toBe('café');
        expect(meters[0].moduleId).toBe('__vuTap_caf_');
    });

    test('no outs produce an empty vuMeters list', () => {
        const patch = execPatch(`const _ = $sine('c4')`);
        expect(vuMeters(patch)).toEqual([]);
        const root = moduleById(patch, 'ROOT_OUTPUT');
        expect(root.moduleType).toBe('$signal');
    });

    test("a meter's source location is its track's label", () => {
        const patch = execPatch(`const f = 1\n  lead: $sine('c4')`);
        expect(vuMeters(patch)[0].sourceLocation).toMatchObject({
            column: 3,
            line: 2,
        });
    });

    test('collection out produces one group', () => {
        const patch = execPatch(`chord: $saw(['c3', 'e3', 'g3'])`);
        const meters = vuMeters(patch).filter((m) => !m.main);
        expect(meters).toHaveLength(1);
        expect(meters[0].channels).toBe(2);
    });
});

describe('pan lifting', () => {
    test('stereo out with no pan lifts a centered pan _smoothControl', () => {
        const patch = execPatch(`lead: $sine('c4')`);
        const pan = moduleById(patch, '__vuPan_lead');
        expect(pan.moduleType).toBe('_smoothControl');
        expect(pan.params.value).toBe(0);
        const meter = vuMeters(patch)[0];
        expect(meter.pan).toEqual({
            locked: false,
            moduleId: '__vuPan_lead',
            value: 0,
        });
        // The out's `$pan` is cabled from the lifted signal.
        const mixers = patch.modules.filter(
            (m) =>
                m.moduleType === '$pan' &&
                JSON.stringify(m.params.pan ?? '').includes('__vuPan_lead'),
        );
        expect(mixers).toHaveLength(1);
    });

    test('a numeric pan option seeds the lifted signal', () => {
        const patch = execPatch(`lead: $sine('c4').track({ pan: -2.5 })`);
        expect(moduleById(patch, '__vuPan_lead').params.value).toBe(-2.5);
        expect(vuMeters(patch)[0].pan?.value).toBe(-2.5);
    });

    test('a signal-valued pan renders locked, with a live tap', () => {
        const patch = execPatch(
            `lead: $sine('c4').track({ pan: $sine('1hz') })`,
        );
        expect(patch.modules.some((m) => m.id === '__vuPan_lead')).toBe(false);
        const meter = vuMeters(patch)[0];
        expect(meter.pan).toEqual({
            locked: true,
            moduleId: null,
            sourceIndex: 0,
            value: null,
        });
        expect(meter.controlSources![0].portName).toBe('output');
    });

    test('editable pans carry no lock or tap', () => {
        const patch = execPatch(`lead: $sine('c4')`);
        const meter = vuMeters(patch)[0];
        expect(meter.pan?.locked).toBe(false);
        expect(meter.pan?.sourceIndex).toBeUndefined();
        expect(meter.controlSources).toBeUndefined();
    });

    test('mono outs have no pan control', () => {
        const patch = execPatch(`bass$0m: $saw('c2')`);
        const meter = vuMeters(patch)[0];
        expect(meter.pan).toBeNull();
        expect(patch.modules.some((m) => m.id.startsWith('__vuPan_'))).toBe(
            false,
        );
    });
});

describe('gain lifting', () => {
    test('an absent gain lifts a unity gain _smoothControl', () => {
        const patch = execPatch(`lead: $sine('c4')`);
        const gain = moduleById(patch, '__vuGain_lead');
        expect(gain.moduleType).toBe('_smoothControl');
        expect(gain.params.value).toBe(5);
        const meter = vuMeters(patch)[0];
        expect(meter.gain).toEqual({
            locked: false,
            moduleId: '__vuGain_lead',
            value: 5,
        });
        // The tap is the gain stage itself, fed by the lifted gain.
        const tap = moduleById(patch, '__vuTap_lead');
        expect(tap.moduleType).toBe('$gain');
        expect(JSON.stringify(tap.params.level)).toContain('__vuGain_lead');
    });

    test('a numeric gain option seeds the lifted signal', () => {
        const patch = execPatch(`bass$0m: $saw('c2').track({ gain: 2.5 })`);
        expect(moduleById(patch, '__vuGain_bass').params.value).toBe(2.5);
        expect(vuMeters(patch)[0].gain.value).toBe(2.5);
    });

    test('a signal-valued gain renders locked, with a live tap', () => {
        const patch = execPatch(
            `lead: $sine('c4').track({ gain: $sine('1hz').range(0, 5) })`,
        );
        expect(patch.modules.some((m) => m.id === '__vuGain_lead')).toBe(false);
        const meter = vuMeters(patch)[0];
        expect(meter.gain).toMatchObject({
            locked: true,
            moduleId: null,
            value: null,
        });
        expect(meter.controlSources).toHaveLength(1);
        // The gain stage still compiles and carries the tap.
        expect(moduleById(patch, '__vuTap_lead').moduleType).toBe('$gain');
    });
});

describe('track names', () => {
    test('names colliding after sanitization get distinct ids', () => {
        const patch = execPatch(`
            aé: $sine('c4')
            aè: $saw('c2')
        `);
        const meters = vuMeters(patch).filter((m) => !m.main);
        expect(meters.map((m) => m.moduleId)).toEqual([
            '__vuTap_a_',
            '__vuTap_a__2',
        ]);
    });

    test("a 'main' track never collides with the main gain id", () => {
        const patch = execPatch(`main: $sine('c4')`);
        expect(vuMeters(patch)[0].moduleId).toBe('__vuTap_main_2');
        expect(moduleById(patch, '__vuGain_main').moduleType).toBe(
            '_smoothControl',
        );
    });
});

describe('output channel bounds', () => {
    test('a mono out reaches the engine’s last channel', () => {
        const patch = execPatch(`out$63m: $sine('c4')`);
        const source = moduleById(patch, 'ROOT_OUTPUT').params
            .value as unknown[];
        expect(source).toHaveLength(64);
        expect(vuMeters(patch)[0].baseChannel).toBe(63);
    });

    test('a stereo out reaches the last pair', () => {
        const patch = execPatch(`out$62: $sine('c4')`);
        const source = moduleById(patch, 'ROOT_OUTPUT').params
            .value as unknown[];
        expect(source).toHaveLength(64);
    });

    test('channels past the engine width throw', () => {
        expect(() => execPatch(`out$64m: $sine('c4')`)).toThrow(
            'channel must be 0-63',
        );
        // A stereo pair needs its right channel to fit too.
        expect(() => execPatch(`out$63: $sine('c4')`)).toThrow(
            'channel must be 0-62',
        );
    });
});

describe('gate chain compilation', () => {
    test('the tap id always sits on the gain stage', () => {
        const patch = execPatch(`lead: $sine('c4')`);
        expect(moduleById(patch, '__vuTap_lead').moduleType).toBe('$gain');
    });

    test('gate chain: a $signal drives a _trackGate fed by the tap', () => {
        const patch = execPatch(`lead: $sine('c4')`);

        const mute = moduleById(patch, '__vuMute_lead');
        expect(mute.moduleType).toBe('$signal');
        expect(mute.params.value).toBe(5);
        // The gate switches on this patch's mute state from a swap's first
        // sample, not on a glide toward it.
        expect(mute.skipStateTransfer).toBe(true);

        const gates = patch.modules.filter(
            (m) => m.moduleType === '_trackGate',
        );
        expect(gates).toHaveLength(1);
        expect(gates[0].params.gate).toMatchObject([
            { module: '__vuMute_lead', type: 'cable' },
        ]);
        expect(JSON.stringify(gates[0].params.input)).toContain('__vuTap_lead');
        // The gate keeps its state across a swap, so it fades rather than
        // jumps.
        expect(gates[0].skipStateTransfer).toBeUndefined();
    });

    test("a group's gate also gates its members' sends", () => {
        const patch = execPatch(
            `fx: $bus()\ndrums: $group()\nkick$drums: $sine('c1').track({ sends: fx })`,
        );
        const reading = patch.modules.filter(
            (m) =>
                m.moduleType === '_trackGate' &&
                JSON.stringify(m.params.gate).includes('__vuMute_drums'),
        );
        expect(reading.map((m) => m.id).sort()).toEqual([
            '__vuGate_drums',
            '__vuSendGate_kick>drums',
        ]);
    });

    test('a gate keeps its id when a track is added before it', () => {
        // A gate's fade carries over by id, so a gate must never take over
        // another track's.
        const gateIds = (source: string) =>
            execPatch(source)
                .modules.filter((m) => m.moduleType === '_trackGate')
                .map((m) => m.id)
                .sort();
        expect(gateIds(`b: $saw('c3')`)).toEqual(['__vuGate_b']);
        expect(gateIds(`a: $sine('c4')\nb: $saw('c3')`)).toEqual([
            '__vuGate_a',
            '__vuGate_b',
        ]);
    });

    test('send gates whose track and group names run together stay apart', () => {
        const sendGates = (tracks: string[]) =>
            execPatch(
                ['fx: $bus()', 'b_c: $group()', 'c: $group()', ...tracks].join(
                    '\n',
                ),
            )
                .modules.filter((m) => m.moduleType === '_trackGate')
                .map((m) => m.id)
                .filter((id) => id.startsWith('__vuSendGate_'))
                .sort();
        const a = "a$b_c: $sine('c1').track({ sends: fx })";
        const ab = "a_b$c: $sine('c2').track({ sends: fx })";
        expect(sendGates([a, ab])).toEqual([
            '__vuSendGate_a>b_c',
            '__vuSendGate_a_b>c',
        ]);
        expect(sendGates([ab, a])).toEqual(sendGates([a, ab]));
        expect(sendGates([ab])).toEqual(['__vuSendGate_a_b>c']);
    });

    test('mute composes with a user gain (both stages present)', () => {
        const patch = execPatch(`_lead: $sine('c4').track({ gain: 2 })`);
        // Tap = the gain stage; the gate stage reads from it.
        expect(moduleById(patch, '__vuTap_lead').moduleType).toBe('$gain');
        expect(patch.mixer?.strips[0]).toMatchObject({
            mute: true,
            muteModuleId: '__vuMute_lead',
        });
    });

    test('a fresh execution resets ordinals and labels', () => {
        const first = execPatch(`a: $sine('c4')`);
        expect(vuMeters(first).filter((m) => !m.main)).toHaveLength(1);
        // The same label compiles again — builder state does not leak
        // between executions.
        const second = execPatch(`a: $sine('c4')`);
        expect(vuMeters(second)[0].moduleId).toBe('__vuTap_a');
        const third = execPatch(`b: $sine('c4')`);
        expect(vuMeters(third)[0].moduleId).toBe('__vuTap_b');
    });
});

describe('$trackTap', () => {
    /** The `$signal` module created inside binding `name`. */
    function signalByBinding(patch: PatchGraph, name: string): ModuleSpec {
        return moduleById(patch, `${name}/$signal-1`);
    }

    /** The cable(s) feeding the `probe` $signal's value. */
    function probe(
        patch: PatchGraph,
    ): { lane: number; module: string; port: string }[] {
        const source = signalByBinding(patch, 'probe').params.value;
        return (Array.isArray(source) ? source : [source]) as {
            lane: number;
            module: string;
            port: string;
        }[];
    }

    test('the tap is its post-gate audio, one lane', () => {
        const patch = execPatch(`
            const probe = $signal($trackTap('bass'))
            bass: $saw('c2')
        `);
        expect(probe(patch)).toHaveLength(1);
        const [lane] = probe(patch);
        expect(lane).toMatchObject({ lane: 0 });
        const gate = moduleById(patch, lane.module);
        expect(gate.moduleType).toBe('_trackGate');
        expect(gate.params.gate).toMatchObject([{ module: '__vuMute_bass' }]);
    });

    test('a mono out taps one lane', () => {
        const patch = execPatch(`
            bass$0m: $saw('c2')
            const probe = $signal($trackTap('bass'))
        `);
        expect(probe(patch)).toHaveLength(1);
    });

    test('.active taps the mute/solo gate', () => {
        const patch = execPatch(`
            const probe = $signal($trackTap('bass').active)
            bass: $saw('c2')
            S_lead: $sine('c4')
        `);
        expect(probe(patch)[0]).toMatchObject({
            module: '__vuMute_bass',
            port: 'output',
        });
    });

    test('.level and .panning tap the lifted controls', () => {
        const patch = execPatch(`
            const tap = $trackTap('bass')
            bass: $saw('c2').track({ gain: 3, pan: -2 })
            const probe = $signal(tap.level)
            const panProbe = $signal(tap.panning)
        `);
        expect(probe(patch)[0]).toMatchObject({ module: '__vuGain_bass' });
        expect(signalByBinding(patch, 'panProbe').params.value).toMatchObject([
            { module: '__vuPan_bass' },
        ]);
    });

    /**
     * The `$signal` a tap control wraps a source in: the source's first
     * lane, and the range the wrapper declares.
     */
    function wrapped(patch: PatchGraph, cable: unknown) {
        const [{ module }] = (Array.isArray(cable) ? cable : [cable]) as {
            module: string;
        }[];
        const wrapper = moduleById(patch, module);
        expect(wrapper.moduleType).toBe('$signal');
        const { max, min, value } = wrapper.params;
        return { max, min, value };
    }

    test('other gain and pan signals are tapped through a ranged $signal', () => {
        const patch = execPatch(`
            const g = $signal(4)
            const p = $signal(1)
            bass: $saw('c2').track({ gain: g, pan: p })
            const probe = $signal($trackTap('bass').level)
            const panProbe = $signal($trackTap('bass').panning)
        `);
        expect(wrapped(patch, probe(patch))).toMatchObject({
            max: 10,
            min: 0,
            value: { module: 'g/$signal-1' },
        });
        expect(
            wrapped(patch, signalByBinding(patch, 'panProbe').params.value),
        ).toMatchObject({ max: 5, min: -5, value: { module: 'p/$signal-1' } });
    });

    test('a mono out pans center', () => {
        const patch = execPatch(`
            bass$0m: $saw('c2')
            const probe = $signal($trackTap('bass').panning)
        `);
        expect(wrapped(patch, probe(patch)).value).toBe(0);
    });

    /** The `$remap` params behind a probe on `x.range(...)`. */
    function remapParams(patch: PatchGraph, binding: string) {
        const [cable] = signalByBinding(patch, binding).params.value as {
            module: string;
        }[];
        const remap = moduleById(patch, cable.module);
        expect(remap.moduleType).toBe('$remap');
        return remap.params;
    }

    test('properties map from the ranges their controls declare', () => {
        const patch = execPatch(`
            bass: $saw('c2')
            const active = $signal(bass.active.range(-1, 1))
            const level = $signal(bass.level.range(-1, 1))
            const pan = $signal(bass.panning.range(-1, 1))
        `);
        const sources = {
            active: '__vuMute_bass',
            level: '__vuGain_bass',
            pan: '__vuPan_bass',
        };
        for (const [id, module] of Object.entries(sources)) {
            const remap = remapParams(patch, id);
            expect(remap).not.toHaveProperty('inMin');
            expect(remap).not.toHaveProperty('inMax');
            expect(remap.input).toMatchObject([{ module }]);
        }
        expect(moduleById(patch, '__vuMute_bass').params).toMatchObject({
            max: 5,
            min: 0,
        });
        expect(moduleById(patch, '__vuGain_bass').params).toMatchObject({
            max: 10,
            min: 0,
        });
        expect(moduleById(patch, '__vuPan_bass').params).toMatchObject({
            max: 5,
            min: -5,
        });
    });

    test('a ranged gain signal is tapped, lending .level its range', () => {
        const patch = execPatch(`
            bass: $saw('c2').track({ gain: $sine('1hz').range(1, 4) })
            const level = $signal($trackTap('bass').level.range(-1, 1))
        `);
        const level = remapParams(patch, 'level');
        expect(level).not.toHaveProperty('inMin');
        const [cable] = level.input as { module: string }[];
        expect(moduleById(patch, cable.module).moduleType).toBe('$remap');
    });

    test('a sequenced gain reads its $cycle', () => {
        const patch = execPatch(`
            bass: $saw('c2').track({ gain: $('1 4') })
            const probe = $signal($trackTap('bass').level)
        `);
        const cycles = patch.modules.filter((m) => m.moduleType === '$cycle');
        expect(cycles).toHaveLength(1);
        expect(wrapped(patch, probe(patch)).value).toMatchObject({
            module: cycles[0].id,
        });
    });

    test('several gain lanes read as the first', () => {
        const patch = execPatch(`
            const a = $sine('1hz').range(1, 2)
            const b = $signal(4)
            bass: $saw('c2').track({ gain: [a, b] })
            mid: $saw('c3').track({ gain: $g1([b, a]) })
            const bassProbe = $signal($trackTap('bass').level)
            const midProbe = $signal($trackTap('mid').level)
        `);
        const [first] = signalByBinding(patch, 'bassProbe').params.value as {
            module: string;
        }[];
        expect(moduleById(patch, first.module).moduleType).toBe('$remap');
        expect(
            wrapped(patch, signalByBinding(patch, 'midProbe').params.value)
                .value,
        ).toMatchObject({ module: 'b/$signal-1' });
    });

    test('a mono out taps its gain', () => {
        const patch = execPatch(`
            bass$0m: $saw('c2').track({ gain: 2 })
            const probe = $signal($trackTap('bass').level)
        `);
        expect(probe(patch)[0]).toMatchObject({ module: '__vuGain_bass' });
        expect(moduleById(patch, '__vuGain_bass').params.value).toBe(2);
    });

    test('a deferred gain is tapped once it is set', () => {
        const patch = execPatch(`
            const gain = $deferred()
            bass: $saw('c2').track({ gain })
            const probe = $signal($trackTap('bass').level)
            const g = $signal(3)
            const _ = gain.set(g)
        `);
        expect(wrapped(patch, probe(patch)).value).toMatchObject({
            module: 'g/$signal-1',
        });
    });

    test('a deferred ranged gain lends .level its range', () => {
        const patch = execPatch(`
            const gain = $deferred()
            bass: $saw('c2').track({ gain })
            const level = $signal($trackTap('bass').level.range(-1, 1))
            const _ = gain.set($sine('1hz').range(1, 4))
        `);
        const [cable] = remapParams(patch, 'level').input as {
            module: string;
        }[];
        expect(moduleById(patch, cable.module).moduleType).toBe('$remap');
    });

    test('a tap control can feed its own out', () => {
        const patch = execPatch(`
            bass: $saw('c2').amp(bass.level).track({ gain: 3 })
        `);
        const amp = patch.modules.find(
            (m) => m.moduleType === '$amp' && !m.id.startsWith('__'),
        )!;
        expect(amp.params.factor).toMatchObject([{ module: '__vuGain_bass' }]);
    });

    test('taps of one out share its sources', () => {
        const patch = execPatch(`
            const g = $signal(4)
            bass: $saw('c2').track({ gain: g })
            mid: $saw('c3').track({ gain: g })
            const one = $signal($trackTap('bass').level)
            const two = $signal($trackTap('bass').level)
            const three = $signal($trackTap('mid').level)
        `);
        const [one, two, three] = ['one', 'two', 'three'].map(
            (id) => signalByBinding(patch, id).params.value,
        );
        expect(two).toEqual(one);
        expect(three).not.toEqual(one);
    });

    test('a pattern gain plays through its $cycle', () => {
        const patch = execPatch(`
            bass: $saw('c2').track({ gain: $('1 4') })
            const probe = $signal($trackTap('bass').level)
        `);
        expect(
            patch.modules.filter((m) => m.moduleType === '$cycle').length,
        ).toBe(1);
    });

    test('slices keep the tap properties', () => {
        const patch = execPatch(`
            bass: $saw('c2')
            const left = $trackTap('bass').chunk(1)[0]
            const probe = $signal(left.active)
            const audio = $signal(left)
        `);
        expect(probe(patch)[0]).toMatchObject({ module: '__vuMute_bass' });
        expect(signalByBinding(patch, 'audio').params.value).toHaveLength(1);
    });

    test('a control driven by a tap meters the resolved source', () => {
        const patch = execPatch(`
            bass: $saw('c2')
            lead: $sine('c5').track({ pan: $trackTap('bass').panning })
        `);
        const lead = vuMeters(patch).find((m) => m.key === 'lead')!;
        expect(lead.controlSources![lead.pan!.sourceIndex!]).toEqual({
            lane: 0,
            moduleId: '__vuPan_bass',
            portName: 'output',
        });
    });

    test('a name no track has throws', () => {
        expect(() =>
            runPatch(`
                lead: $sine('c4')
                const probe = $signal($trackTap('laed'))
            `),
        ).toThrow(/no track is named "laed"/);
    });

    test('an empty name throws', () => {
        expect(() => runPatch(`const _ = $trackTap('')`)).toThrow(
            /non-empty string/,
        );
    });
});
