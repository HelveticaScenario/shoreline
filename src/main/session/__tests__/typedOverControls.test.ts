/**
 * What a performer types over a value that they set with a control is their
 * edit, also where that is what the code read before the control moved.
 */

import { diffEdit } from '@shoreline/lang';
import { afterEach, describe, expect, it } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';

let sim: HostSim;
afterEach(async () => {
    await sim.host.dispose();
});

/** A control of a track, the only one if none is given. */
const mixer = (
    action: Extract<SemanticControlIntent, { kind: 'mixer' }>['action'],
    trackKey = 'kick',
    main = false,
): SemanticControlIntent => ({
    action,
    bufferPath: SONG,
    kind: 'mixer',
    main,
    trackKey,
});

const CONTROLS: readonly [
    name: string,
    played: string,
    moved: string,
    control: SemanticControlIntent,
][] = [
    [
        'a gain',
        "kick: $sine('c1').track({ gain: 4 })",
        "kick: $sine('c1').track({ gain: 2 })",
        mixer({ type: 'gain', value: 2 }),
    ],
    [
        'a pan to the other side',
        "kick: $sine('c1').track({ pan: 2 })",
        "kick: $sine('c1').track({ pan: -2 })",
        mixer({ type: 'pan', value: -2 }),
    ],
    [
        'an opacity',
        'kick: $v.osc(3).track({ opacity: 1 })',
        'kick: $v.osc(3).track({ opacity: 0.3 })',
        mixer({ level: 'opacity', type: 'video', value: 0.3 }),
    ],
    [
        'a slider',
        "kick: $sine($slider('pitch', 1, 0, 5))",
        "kick: $sine($slider('pitch', 3, 0, 5))",
        {
            bufferPath: SONG,
            group: ['kick'],
            kind: 'slider',
            label: 'pitch',
            value: 3,
        },
    ],
    [
        'a slider to below 0',
        "kick: $sine($slider('pitch', 1, -5, 5))",
        "kick: $sine($slider('pitch', -1, -5, 5))",
        {
            bufferPath: SONG,
            group: ['kick'],
            kind: 'slider',
            label: 'pitch',
            value: -1,
        },
    ],
    [
        'a mute',
        'kick: $v.osc(3)',
        '_kick: $v.osc(3)',
        mixer({ prop: 'mute', type: 'state', value: true }),
    ],
    [
        'a blend',
        'kick: $v.osc(3)',
        "kick: $v.osc(3).track({ blend: 'add' })",
        mixer({ type: 'blend', value: 'add' }),
    ],
    [
        'a gain on a line of its own',
        "kick: $sine('c1').track({\n    pan: 1,\n})",
        "kick: $sine('c1').track({\n    pan: 1,\n    gain: 2,\n})",
        mixer({ type: 'gain', value: 2 }),
    ],
    [
        'a zoom on a line of its own',
        "kick: $v.osc(3).track({\n    blend: 'add',\n})",
        "kick: $v.osc(3).track({\n    blend: 'add',\n    zoom: 2,\n})",
        mixer({ level: 'zoom', type: 'video', value: 2 }),
    ],
    [
        'a pan in empty options',
        "kick: $sine('c1').track({ })",
        "kick: $sine('c1').track({ pan: -2 })",
        mixer({ type: 'pan', value: -2 }),
    ],
];

/** What turns the text into `after`, as one edit or a key at a time. */
function typeBack(after: string, isByKeys: boolean): void {
    const { end, start, text } = diffEdit(sim.text(SONG), after)!;
    const write = (from: number, length: number, added: string) =>
        sim.edit('ben', SONG, (doc) => {
            doc.delete(from, length);
            doc.insert(from, added);
        });
    if (!isByKeys) {
        write(start, end - start, text);
        return;
    }
    for (let at = end; at > start; at--) {
        write(at - 1, 1, '');
    }
    text.split('').forEach((key, i) => write(start + i, 0, key));
}

it.each([
    ['kick, back', 'kick, back'],
    ['kick, back', 'back, kick'],
    ['back, kick', 'kick, back'],
    ['back, kick', 'back, kick'],
])('mutes of %s typed back in the order %s play', async (muted, order) => {
    const played = "kick: $sine('c1')\nback: $v.osc(3)\nlead: $saw('c3')\n";
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ben', SONG);
    for (const key of muted.split(', ')) {
        const mute = mixer({ prop: 'mute', type: 'state', value: true }, key);
        await sim.host.commitControlIntent(mute, 'ben');
    }
    for (const key of order.split(', ')) {
        sim.replace('ben', SONG, `_${key}`, key);
    }
    expect(sim.text(SONG)).toBe(played);
    expect(sim.owners(SONG)).toEqual(['ben', 'ben']);
    expect(await sim.run('ben', SONG)).toBe(played);
});

it.each([
    [
        "kick: $sine('c1').track({\n    pan: 1,\n})",
        "$sine('c1')",
        "$sine('c1').amp(1)",
        mixer({ type: 'gain', value: 2 }),
        '    gain: 2,\n',
    ],
    [
        "kick: $v.osc(3).track({\n    blend: 'add',\n})",
        '$v.osc(3)',
        '$v.osc(3).hue(4)',
        mixer({ level: 'zoom', type: 'video', value: 2 }),
        '\n    zoom: 2,',
    ],
    [
        "kick: $sine('c1').track({  })",
        "$sine('c1')",
        "$sine('c1').amp(1)",
        mixer({ type: 'pan', value: -2 }),
        'pan: -2',
    ],
] as const)(
    '%j with %j typed as %j plays without what a control adds once that is deleted',
    async (played, was, is, control, added) => {
        sim = await createHostSim({ [SONG]: played });
        await sim.run('ben', SONG);
        sim.replace('ben', SONG, was, is);
        await sim.host.commitControlIntent(control, 'ben');
        const at = sim.text(SONG).indexOf(added);
        expect(at).toBeGreaterThan(0);
        sim.edit('ben', SONG, (doc) => doc.delete(at, added.length));
        expect(sim.text(SONG)).toBe(played.replace(was, is));
        expect(await sim.run('ben', SONG)).toBe(sim.text(SONG));
    },
);

const MUTE = mixer({ prop: 'mute', type: 'state', value: true });
const SOLO = mixer({ prop: 'solo', type: 'state', value: true });

describe.each([
    ["kick: $sine('c1')", "kick: $sine('c1').amp(2)", MUTE, '_'],
    ["kick: $sine('c1')", "kick: $sine('c1').amp(2)", SOLO, 'S_'],
    ["kick: $sine('c1').scope()", "kick: $sine('c1')", SOLO, 'S_'],
    [
        "kick: $v.osc(3).track({ blend: 'add' })",
        "kick: $v.osc(3).track({ hue: 1, blend: 'add' })",
        MUTE,
        '_',
    ],
])('%j made %j', (played, typed, control, prefix) => {
    it.each(['ben', 'ana'])(
        'plays without the mark that a click of %s gave its label once that is deleted',
        async (clicker) => {
            sim = await createHostSim({ [SONG]: played });
            await sim.run('ben', SONG);
            sim.replace('ben', SONG, played, typed);
            await sim.host.commitControlIntent(control, clicker);
            expect(sim.text(SONG)).toBe(`${prefix}${typed}`);
            sim.edit('ben', SONG, (doc) => doc.delete(0, prefix.length));
            expect(sim.text(SONG)).toBe(typed);
            expect(await sim.run('ben', SONG)).toBe(typed);
            expect(sim.owners(SONG)).toEqual([]);
        },
    );
});

it('the lines of both Main faders typed back play', async () => {
    const played = "kick: $sine('c1')\nback: $v.osc(3)\n";
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ben', SONG);
    const gain = mixer({ type: 'gain', value: 3 }, '', true);
    const opacity = mixer(
        { level: 'opacity', type: 'video', value: 0.3 },
        VIDEO_MAIN_KEY,
        true,
    );
    for (const control of [gain, opacity]) {
        await sim.host.commitControlIntent(control, 'ben');
    }
    expect(sim.text(SONG)).toContain('$setMainGain(3)');
    expect(sim.text(SONG)).toContain('$v.setMainOpacity(0.3)');
    typeBack(played, false);
    expect(await sim.run('ben', SONG)).toBe(played);
});

describe.each(CONTROLS)('%s', (_, played, moved, control) => {
    it.each([
        ['at once', false],
        ['a key at a time', true],
    ])('typed back %s plays', async (_way, isByKeys) => {
        sim = await createHostSim({ [SONG]: played });
        await sim.run('ana', SONG);
        await sim.host.commitControlIntent(control, 'ben');
        expect(sim.text(SONG)).toBe(moved);
        expect(sim.owners(SONG)).toEqual([]);

        typeBack(played, isByKeys);
        expect(sim.text(SONG)).toBe(played);
        expect(new Set(sim.owners(SONG))).toEqual(new Set(['ben']));
        expect(await sim.run('ana', SONG)).toBe(moved);
        expect(await sim.run('ben', SONG)).toBe(played);
        expect(sim.owners(SONG)).toEqual([]);
    });
});
