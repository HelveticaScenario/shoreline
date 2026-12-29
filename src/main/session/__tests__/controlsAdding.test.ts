import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
import { isSameCode } from '../changes/patches';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const KICK = "kick: $sine('c1')";

let sim: HostSim;
afterEach(async () => {
    sim.land();
    await sim.host.dispose();
});

const mainOpacity = (value: number): SemanticControlIntent => ({
    action: { level: 'opacity', type: 'video', value },
    bufferPath: SONG,
    kind: 'mixer',
    main: true,
    trackKey: VIDEO_MAIN_KEY,
});

/** An option of the track `kick`. */
const option = (
    action:
        | { type: 'gain' | 'pan'; value: number }
        | { type: 'blend'; value: 'multiply' }
        | { level: 'opacity' | 'zoom'; type: 'video'; value: number },
): SemanticControlIntent => ({
    action,
    bufferPath: SONG,
    kind: 'mixer',
    main: false,
    trackKey: 'kick',
});

const gain = (value: number, main = false): SemanticControlIntent => ({
    action: { type: 'gain', value },
    bufferPath: SONG,
    kind: 'mixer',
    main,
    trackKey: main ? '' : 'kick',
});

it.each([
    [
        '.track() with another option',
        `${KICK}\n`,
        `${KICK}.track({ spread: 1 })\n`,
        'gain: 4',
        'gain: 2',
    ],
    [
        '.track() with the option',
        `${KICK}\n`,
        `${KICK}.track({ gain: 3 })\n`,
        'gain: 4',
        'gain: 2',
    ],
    [
        'the option last',
        `${KICK}.track({ pan: 1 })\n`,
        `${KICK}.track({ pan: 1, gain: 3 })\n`,
        'gain: 4',
        'gain: 2',
    ],
    [
        'the option first',
        `${KICK}.track({ pan: 1 })\n`,
        `${KICK}.track({ gain: 3, pan: 1 })\n`,
        'gain: 4',
        'gain: 2',
    ],
    [
        'another option last',
        `${KICK}.track({ pan: 1 })\n`,
        `${KICK}.track({ pan: 1, spread: 1 })\n`,
        'gain: 4',
        'gain: 2',
    ],
])(
    'a fader moved once someone typed %s plays once in their update',
    async (_, played, typed, was, is) => {
        sim = await createHostSim({ [SONG]: played });
        await sim.run('ana', SONG);
        sim.replace('ana', SONG, played, typed);
        await sim.host.commitControlIntent(gain(4), 'ben');
        sim.replace('ana', SONG, was, is);
        expect(await sim.run('ana', SONG)).toBe(sim.text(SONG));
        expect(await sim.run('ben', SONG)).toBe(sim.text(SONG));
    },
);

it.each([
    ['last', `${KICK}\n$setMainGain(3)\n`],
    ['first', `$setMainGain(3)\n${KICK}\n`],
])('so does the main fader, with its line typed %s', async (_, typed) => {
    sim = await createHostSim({ [SONG]: `${KICK}\n` });
    await sim.run('ana', SONG);
    sim.replace('ana', SONG, `${KICK}\n`, typed);
    await sim.host.commitControlIntent(gain(4, true), 'ben');
    sim.replace('ana', SONG, 'Gain(4)', 'Gain(2)');
    expect(await sim.run('ana', SONG)).toBe(sim.text(SONG));
});

it.each([
    ['last', (pictures: string) => `${pictures}$v.setMainOpacity(0.5)\n`],
    ['first', (pictures: string) => `$v.setMainOpacity(0.5)\n${pictures}`],
])(
    'the Main fader of the pictures is held by whoever typed its line %s',
    async (_, typed) => {
        const pictures = 'back: $v.osc(9)\n';
        sim = await createHostSim({ [SONG]: pictures });
        await sim.run('ana', SONG);
        sim.replace('ana', SONG, pictures, typed(pictures));
        await sim.host.commitControlIntent(mainOpacity(0.75), 'ben');
        expect(sim.text(SONG).match(/setMainOpacity\(/g)).toHaveLength(1);
        sim.replace('ana', SONG, 'Opacity(0.75)', 'Opacity(0.25)');
        expect(sim.owners(SONG)).toEqual(['ana']);
        expect(await sim.run('ana', SONG)).toBe(sim.text(SONG));
        expect(sim.text(SONG)).toBe(typed(pictures).replace('0.5', '0.25'));
    },
);

it.each([
    ['gain', "$sine('c1')", '$v.osc(3)', { type: 'gain', value: 3 }],
    [
        'gain',
        "$sine('c1').amp(2)",
        '$v.osc(3).hue(0.2)',
        { type: 'gain', value: 3 },
    ],
    [
        'pan',
        "$sine('c1').track({ gain: 2 })",
        '$v.osc(3).track({ opacity: 0.5 })',
        { type: 'pan', value: 1 },
    ],
    [
        'opacity',
        '$v.osc(3)',
        "$sine('c1')",
        { level: 'opacity', type: 'video', value: 0.5 },
    ],
    [
        'zoom',
        '$v.osc(3).track({ opacity: 0.5 })',
        "$sine('c1').track({ gain: 2 })",
        { level: 'zoom', type: 'video', value: 2 },
    ],
] as const)(
    'the %s of %s is not in the update of whoever retyped it as %s',
    async (_, played, typed, action) => {
        sim = await createHostSim({ [SONG]: `kick: ${played}\n` });
        await sim.run('ana', SONG);
        sim.replace('ben', SONG, played, typed);
        await sim.host.commitControlIntent(option(action), 'ana');
        expect(sim.text(SONG)).toBe(`kick: ${typed}\n`);
        expect(await sim.run('ben', SONG)).toBe(sim.text(SONG));
        expect(await sim.run('ana', SONG)).toBe(sim.text(SONG));
    },
);

it('a fader of a track that reads a const retyped as a picture goes the same way', async () => {
    const played = "const pic = $sine('c1')\nkick: pic\n";
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ana', SONG);
    sim.replace('ben', SONG, "$sine('c1')", '$v.osc(3)');
    await sim.host.commitControlIntent(gain(3), 'ana');
    expect(await sim.run('ben', SONG)).toBe(
        'const pic = $v.osc(3)\nkick: pic\n',
    );
});

const FADE = option({ level: 'opacity', type: 'video', value: 0.3 });
const ZOOM = option({ level: 'zoom', type: 'video', value: 2 });
const PAN = option({ type: 'pan', value: -2 });
const BLEND = option({ type: 'blend', value: 'multiply' });
const PICTURE = 'kick: $v.osc(3)';

/** A patch, what Ben makes of it, a control that Ana moves then, and the text. */
const BESIDE: readonly [
    played: string,
    typed: string,
    control: SemanticControlIntent,
    text: string,
][] = [
    [
        PICTURE,
        `${PICTURE}.track({ blend: 'add' })`,
        FADE,
        `${PICTURE}.track({ blend: 'add', opacity: 0.3 })`,
    ],
    [
        PICTURE,
        `${PICTURE}.track({blend: 'add', zoom: 2})`,
        FADE,
        `${PICTURE}.track({blend: 'add', zoom: 2, opacity: 0.3})`,
    ],
    [
        PICTURE,
        `${PICTURE}.track({\n    blend: 'add',\n    zoom: 2,\n})`,
        FADE,
        `${PICTURE}.track({\n    blend: 'add',\n    zoom: 2,\n    opacity: 0.3,\n})`,
    ],
    [
        `${PICTURE}.scope()`,
        `${PICTURE}.track({ blend: 'add' }).scope()`,
        FADE,
        `${PICTURE}.track({ blend: 'add', opacity: 0.3 }).scope()`,
    ],
    [
        KICK,
        `${KICK}.track({ pan: 1 })`,
        gain(3),
        `${KICK}.track({ pan: 1, gain: 3 })`,
    ],
    [PICTURE, `${PICTURE}.track()`, FADE, `${PICTURE}.track({ opacity: 0.3 })`],
    [
        `${PICTURE}.track({ opacity: 0.5 })`,
        `${PICTURE}.hue(0.2)`,
        FADE,
        `${PICTURE}.hue(0.2).track({ opacity: 0.3 })`,
    ],
    [
        `${PICTURE}.track({ opacity: 0.5 })`,
        `${PICTURE}.track({ blend: 'add' })`,
        FADE,
        `${PICTURE}.track({ blend: 'add', opacity: 0.3 })`,
    ],
    [
        `${PICTURE}.track({ opacity: 0.5 })`,
        `${PICTURE}.track({ })`,
        ZOOM,
        `${PICTURE}.track({ zoom: 2 })`,
    ],
    [
        `${KICK}.track({ gain: 4 })`,
        `${KICK}.track({  })`,
        gain(3),
        `${KICK}.track({ gain: 3 })`,
    ],
    [
        `${KICK}.track({ gain: 4 })`,
        `${KICK}.track({  })`,
        PAN,
        `${KICK}.track({ pan: -2 })`,
    ],
    [
        `${PICTURE}.track({ opacity: 0.5 })`,
        `${PICTURE}.track({  })`,
        ZOOM,
        `${PICTURE}.track({ zoom: 2 })`,
    ],
    [
        `${KICK}.track({ gain: 4, pan: 1 })`,
        `${KICK}.track({ pan: 1 })`,
        gain(3),
        `${KICK}.track({ pan: 1, gain: 3 })`,
    ],
    [
        `${KICK}.track({ spread: 1, gain: 4, pan: 1 })`,
        `${KICK}.track({ spread: 1, pan: 1 })`,
        gain(3),
        `${KICK}.track({ spread: 1, pan: 1, gain: 3 })`,
    ],
    [
        `${PICTURE}.track({ opacity: 0.5, blend: 'add' })`,
        `${PICTURE}.track({ blend: 'add' })`,
        FADE,
        `${PICTURE}.track({ blend: 'add', opacity: 0.3 })`,
    ],
    [
        `${KICK}.track({\n    gain: 4,\n    pan: 1,\n})`,
        `${KICK}.track({\n    pan: 1,\n})`,
        gain(3),
        `${KICK}.track({\n    pan: 1,\n    gain: 3,\n})`,
    ],
    [
        `${KICK}.track({\n    gain: 4,\n})`,
        `${KICK}.track({\n})`,
        PAN,
        `${KICK}.track({ pan: -2 })`,
    ],
    [
        `${KICK}.track({ pan: 1 })`,
        `${KICK}.track({\n    pan: 1,\n    spread: 1,\n})`,
        gain(3),
        `${KICK}.track({\n    pan: 1,\n    spread: 1,\n    gain: 3,\n})`,
    ],
    [
        KICK,
        "kick: $saw('c1').track({ gain: 4 })",
        PAN,
        "kick: $saw('c1').track({ gain: 4, pan: -2 })",
    ],
    [
        `${KICK}.track({ gain: 4 })`,
        "kick: $saw('c1').lpf(300).track({ pan: 1 })",
        gain(3),
        "kick: $saw('c1').lpf(300).track({ pan: 1, gain: 3 })",
    ],
    [
        KICK,
        `${KICK}.track({ pan: 1 }).lpf(300)`,
        gain(3),
        `${KICK}.track({ pan: 1 }).lpf(300).track({ gain: 3 })`,
    ],
    [
        KICK,
        `${KICK}.lpf(300)`,
        gain(3, true),
        `${KICK}.lpf(300)\n$setMainGain(3)`,
    ],
];

describe.each([['ana'], ['ben']])('with %s first to update', (first) => {
    it.each(BESIDE)(
        '%j made %j has the control that moved since',
        async (played, typed, control, text) => {
            sim = await createHostSim({ [SONG]: `${played}\n` });
            await sim.run('ana', SONG);
            sim.replace('ben', SONG, played, typed);
            await sim.host.commitControlIntent(control, 'ana');
            expect(sim.text(SONG)).toBe(`${text}\n`);
            expect(sim.owners(SONG)).not.toContain('ana');
            if (first === 'ana') {
                // She only moved a control, so she is asked for nothing.
                const plays = await sim.run('ana', SONG);
                // Nor is what the control added there twice.
                for (const set of ['.track(', '$setMainGain(']) {
                    expect(plays.split(set).length).toBeLessThan(3);
                }
            }
            expect(await sim.run('ben', SONG)).toBe(sim.text(SONG));
        },
    );
});

const LONG_PICTURE = 'kick: $v.osc(3, 0.1, 0.4).rotate(0.5).kaleid(4)';
const NOTES = "kick: $sine('c1 e2 e2')";
const LONG_KICK = "kick: $sine('c1 e2 e2 e2 e2 e2 e2 e2 e2 e2 e2')";

/**
 * A patch, what Ben makes of it, two controls that Ana moves then, and what plays
 * once only she has updated.
 */
const TWICE: readonly [
    played: string,
    typed: string,
    controls: readonly SemanticControlIntent[],
    heard: string,
][] = [
    [
        LONG_PICTURE,
        `${LONG_PICTURE}.track({ hue: 1 })`,
        [BLEND, FADE],
        `${LONG_PICTURE}.track({ blend: 'multiply', opacity: 0.3 })`,
    ],
    [
        `${LONG_PICTURE}.track({ })`,
        `${LONG_PICTURE}.track({ hue: 1 })`,
        [BLEND, FADE],
        `${LONG_PICTURE}.track({ blend: 'multiply', opacity: 0.3 })`,
    ],
    [
        `${LONG_PICTURE}.track({ hue: 1 }).blur(0.2)`,
        `${LONG_PICTURE}.blur(0.2).track({ hue: 1 })`,
        [FADE, BLEND],
        `${LONG_PICTURE}.track({ hue: 1 }).blur(0.2).track({ opacity: 0.3, blend: 'multiply' })`,
    ],
    [
        LONG_KICK,
        `${LONG_KICK}.track({ spread: 1 })`,
        [gain(3), PAN],
        `${LONG_KICK}.track({ gain: 3, pan: -2 })`,
    ],
    [
        `${LONG_KICK}.track({ spread: 1 })`,
        LONG_KICK,
        [gain(3), PAN],
        `${LONG_KICK}.track({ spread: 1, gain: 3, pan: -2 })`,
    ],
    [
        `${LONG_KICK}.track({ spread: 1 })`,
        `${LONG_KICK}.track({ pan: 1, spread: 1 })`,
        [PAN, gain(3)],
        `${LONG_KICK}.track({ spread: 1, pan: -2, gain: 3 })`,
    ],
    [
        `${NOTES}.track({ spread: 1 }).lpf(300)`,
        `${NOTES}.lpf(300).track({ spread: 1 })`,
        [gain(3), PAN],
        `${NOTES}.track({ spread: 1 }).lpf(300).track({ gain: 3, pan: -2 })`,
    ],
];

describe.each([['ana'], ['ben']])('with %s first to update', (first) => {
    it.each(TWICE)(
        '%j made %j has both of the controls that moved since',
        async (played, typed, controls, heard) => {
            sim = await createHostSim({ [SONG]: `${played}\n` });
            await sim.run('ana', SONG);
            sim.replace('ben', SONG, played, typed);
            for (const control of controls) {
                await sim.host.commitControlIntent(control, 'ana');
            }
            expect(sim.owners(SONG)).not.toContain('ana');
            if (first === 'ana') {
                const plays = await sim.run('ana', SONG);
                expect([plays, heard]).toSatisfy(areSame);
            }
            const plays = await sim.run('ben', SONG);
            expect([plays, sim.text(SONG)]).toSatisfy(areSame);
            expect(await sim.run('ana', SONG)).toBe(plays);
        },
    );
});

/** Whether two texts are one code, whatever their layout. */
const areSame = ([one, other]: string[]) => isSameCode(one, other);

describe.each([
    [KICK, 'pan: 1', gain(3), 'gain: 3'],
    [PICTURE, 'hue: 1', BLEND, "blend: 'multiply'"],
] as const)('in the options of %j', (code, entry, control, written) => {
    it.each([
        ['that someone else emptied', entry, '', '{  }', '{   }'],
        ['with an option that someone else deletes', '', entry, '{', '{ '],
    ])(
        'a space typed %s leaves a control in both updates',
        async (_, was, added, brace, spaced) => {
            for (const [first, second] of [
                ['ana', 'ben'],
                ['ben', 'ana'],
            ]) {
                sim = await createHostSim({
                    [SONG]: `${code}.track({ ${was} })\n`,
                });
                await sim.run('ana', SONG);
                if (was) {
                    sim.replace('ben', SONG, was, '');
                    sim.replace('ana', SONG, brace, spaced);
                } else {
                    sim.replace('ana', SONG, '{  }', `{ ${added}  }`);
                    sim.replace('ben', SONG, added, '');
                }
                expect(sim.text(SONG)).toContain('{   }');
                await sim.host.commitControlIntent(control, 'ana');
                expect(sim.text(SONG)).toBe(`${code}.track({ ${written} })\n`);
                expect(await sim.run(first, SONG)).toContain(written);
                const plays = await sim.run(second, SONG);
                expect([plays, sim.text(SONG)]).toSatisfy(areSame);
                await sim.host.dispose();
            }
        },
    );
});

it('a fader beside edits of two performers leaves each of them theirs', async () => {
    const options = '.track({ zoom: 3, hue: 1 })';
    sim = await createHostSim({ [SONG]: `${LONG_PICTURE}${options}\n` });
    await sim.run('ana', SONG);
    sim.replace('ana', SONG, options, '');
    await sim.host.commitControlIntent(FADE, 'ben');
    sim.replace('ben', SONG, '0.3 }', '0.7 }');
    await sim.host.commitControlIntent(ZOOM, 'ana');
    expect(new Set(sim.owners(SONG))).toEqual(new Set(['ana', 'ben']));
    expect([
        await sim.run('ana', SONG),
        `${LONG_PICTURE}.track({ opacity: 0.3, zoom: 2 })`,
    ]).toSatisfy(areSame);
    const plays = await sim.run('ben', SONG);
    expect([plays, sim.text(SONG)]).toSatisfy(areSame);
});

it('a fader puts back what its performer deleted and leaves the rest deleted', async () => {
    const options = '.track({ zoom: 3, opacity: 0.5 })';
    for (const first of ['ana', 'ben']) {
        sim = await createHostSim({ [SONG]: `${LONG_PICTURE}${options}\n` });
        await sim.run('ana', SONG);
        sim.replace('ben', SONG, 'zoom: 3, ', '');
        sim.replace('ana', SONG, 'opacity: 0.5 ', '');
        await sim.host.commitControlIntent(FADE, 'ana');
        const left = { ana: 'zoom: 3, opacity: 0.3', ben: 'opacity: 0.3' };
        const plays = await sim.run(first, SONG);
        const heard = `${LONG_PICTURE}.track({ ${left[first as 'ana']} })`;
        expect([plays, heard]).toSatisfy(areSame);
        expect([await sim.run('ben', SONG), sim.text(SONG)]).toSatisfy(areSame);
        await sim.host.dispose();
    }
});

it.each([
    [
        KICK,
        `${KICK}.track({ pan: 1, spread: 2 })`,
        'pan: 1',
        'pan: 4',
        `${KICK}.track({ spread: 2, gain: 3 })`,
    ],
    [
        KICK,
        "kick: $sine('d1').lpf(300)",
        "'d1'",
        "'e1'",
        `${KICK}.lpf(300).track({ gain: 3 })`,
    ],
    [
        `${KICK}.amp(2).track({ pan: 1 })`,
        `${KICK}.track({ pan: 1 })`,
        'pan: 1, ',
        '',
        `${KICK}.track({ pan: 1, gain: 3 })`,
    ],
])(
    '%j made %j keeps its other edits once %j is retyped beside a fader',
    async (played, typed, was, is, plays) => {
        sim = await createHostSim({ [SONG]: `${played}\n` });
        await sim.run('ana', SONG);
        sim.replace('ben', SONG, played, typed);
        await sim.host.commitControlIntent(gain(3), 'ana');
        sim.replace('ana', SONG, was, is);
        expect([await sim.run('ben', SONG), plays]).toSatisfy(areSame);
        await sim.run('ana', SONG);
        expect(sim.owners(SONG)).toEqual([]);
    },
);

it('a blend moved in the code alone is an edit, also where it breaks the options into lines', async () => {
    const played = `${LONG_PICTURE}.track({ opacity: 0.5 })\n`;
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ana', SONG);
    sim.replace('ben', SONG, 'opacity: 0.5', 'opacity: 0.5, hue: 1');
    await sim.host.commitControlIntent(
        { ...BLEND, codeOnly: true } as SemanticControlIntent,
        'ana',
    );
    expect(sim.text(SONG)).toContain("\n  blend: 'multiply',\n");
    expect(new Set(sim.owners(SONG))).toEqual(new Set(['ana', 'ben']));
    expect(await sim.run('ben', SONG)).not.toContain('blend');
    const plays = await sim.run('ana', SONG);
    expect([plays, sim.text(SONG)]).toSatisfy(areSame);
});

/** A patch, what Ben makes of it, and the text once Ana moves gain in the code. */
const IN_CODE: readonly [played: string, typed: string, text: string][] = [
    [
        `${KICK}.track({ gain: 4, pan: 1 })`,
        `${KICK}.track({ pan: 1 })`,
        `${KICK}.track({ pan: 1, gain: 3 })`,
    ],
    [
        `${KICK}.track({ pan: 1, gain: 4 })`,
        `${KICK}.track({ pan: 1 })`,
        `${KICK}.track({ pan: 1, gain: 3 })`,
    ],
    [`${KICK}.track({ gain: 4 })`, KICK, `${KICK}.track({ gain: 3 })`],
    [
        `${KICK}.track({ gain: 4 })`,
        `${KICK}.lpf(300)`,
        `${KICK}.lpf(300).track({ gain: 3 })`,
    ],
];

describe.each(IN_CODE)(
    'a fader moved in the code alone, with %j made %j,',
    (played, typed, text) => {
        beforeEach(async () => {
            sim = await createHostSim({ [SONG]: `${played}\n` });
            await sim.run('ana', SONG);
            sim.replace('ben', SONG, played, typed);
            await sim.host.commitControlIntent(
                { ...gain(3), codeOnly: true } as SemanticControlIntent,
                'ana',
            );
            expect(sim.text(SONG)).toBe(`${text}\n`);
            expect(sim.owners(SONG)).toContain('ana');
        });

        it('is not in the update of who deleted the option', async () => {
            expect(await sim.run('ben', SONG)).toBe(`${typed}\n`);
            expect(sim.owners(SONG)).toEqual(['ana']);
            expect(await sim.run('ana', SONG)).toBe(`${text}\n`);
        });

        it('is never left out of the update of who moved it', async () => {
            // Without the deletion there would be two of the option.
            const plays = await sim.run('ana', SONG).catch(String);
            expect(plays).toMatch(/gain: 3|"kind":"needs"/);
        });
    },
);

it('an option deleted where two controls had it back is an edit of who deleted it', async () => {
    const played = `${PICTURE}.track({ opacity: 0.5 })\n`;
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ana', SONG);
    sim.replace('ben', SONG, '.track({ opacity: 0.5 })', '');
    await sim.host.commitControlIntent(ZOOM, 'ben');
    await sim.host.commitControlIntent(FADE, 'ana');
    expect(sim.text(SONG)).toBe(
        `${PICTURE}.track({ zoom: 2, opacity: 0.3 })\n`,
    );
    sim.replace('ana', SONG, 'zoom: 2, ', '');
    expect(sim.owners(SONG)).toEqual(['ana']);
    expect(await sim.run('ana', SONG)).toBe(sim.text(SONG));
});

it('a fader that brings the text to what plays leaves nothing to update', async () => {
    const played = `${KICK}.track({ gain: 4 })`;
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ana', SONG);
    sim.replace('ben', SONG, played, KICK);
    sim.replace('ana', SONG, KICK, `${KICK}.track({ gain: 2 })`);
    await sim.host.commitControlIntent(gain(3), 'ana');
    expect(sim.owners(SONG)).toEqual([]);
    expect(await sim.run('ben', SONG)).toBe(`${KICK}.track({ gain: 3 })`);
});

it('a fader that breaks the options into lines leaves everyone their update', async () => {
    const played =
        'kick: $sine(1.234).track({ spread: 3.02, sends: 4.03 }).scope()\n';
    sim = await createHostSim({ [SONG]: played });
    await sim.run('ana', SONG);
    sim.replace('ben', SONG, '3.02', '1.04');
    sim.replace('cat', SONG, '(1.234)', '(1.234).amp(2.05)');
    await sim.host.commitControlIntent(
        option({ type: 'pan', value: 3.06 }),
        'cat',
    );
    expect(sim.text(SONG)).toContain('\n  pan: 3.06,\n');
    await sim.host.commitControlIntent(gain(4.07), 'cat');
    expect(await sim.run('ben', SONG)).toBe(
        sim.text(SONG).replace('.amp(2.05)', ''),
    );
});

it.each([
    ['gain: 4, ', 'pan: 1', 'pan: 1, spread: 1'],
    ['.track({ gain: 4, pan: 1 })', "$sine('c1')", "$sine('c1').amp(2)"],
])(
    'a fader is in the update of whoever deleted %j, beside an edit of another',
    async (gone, was, is) => {
        sim = await createHostSim({
            [SONG]: `${KICK}.track({ gain: 4, pan: 1 })\n`,
        });
        await sim.run('ana', SONG);
        sim.replace('ben', SONG, gone, '');
        sim.replace('cat', SONG, was, is);
        await sim.host.commitControlIntent(gain(3), 'ana');
        const text = sim.text(SONG);
        expect(text).toContain('gain: 3');
        expect(await sim.run('ana', SONG)).toContain('gain: 3');
        expect(await sim.run('ben', SONG)).toBe(text.replace(is, was));
        expect(await sim.run('cat', SONG)).toBe(text);
    },
);

it('a pan leaves an update what its sender deleted beside a deletion of another', async () => {
    sim = await createHostSim({
        [SONG]: `${KICK}.track({ gain: 4, spread: 1 })\n`,
    });
    await sim.run('ana', SONG);
    sim.replace('ben', SONG, ', spread: 1', '');
    sim.replace('cat', SONG, 'gain: 4 ', '');
    await sim.host.commitControlIntent(PAN, 'ana');
    expect(sim.text(SONG)).toBe(`${KICK}.track({ pan: -2 })\n`);
    const plays = await sim.run('cat', SONG);
    expect(plays).toContain('spread: 1, pan: -2');
    expect(plays).not.toContain('gain');
});

it.each([
    [
        'chain',
        'kick: $v.osc(3)',
        'kick: $v.osc(3).hu',
        'kick: $v.osc(3).hue(1)',
    ],
    [
        'const',
        'const pic = $v.osc(3)\nkick: pic',
        'const pics = $v.osc(3)\nkick: pic',
        'const pics = $v.osc(3)\nkick: pics',
    ],
])(
    'a control of a picture whose %s is half typed is written in the text',
    async (_, played, typing, typed) => {
        sim = await createHostSim({ [SONG]: played });
        await sim.run('ana', SONG);
        sim.replace('ben', SONG, played, typing);
        const fade = option({ level: 'opacity', type: 'video', value: 0.5 });
        expect(await sim.host.commitControlIntent(fade, 'ana')).toMatchObject({
            applied: true,
        });
        const [was, is] = typing.endsWith('pic')
            ? ['kick: pic', 'kick: pics']
            : ['.hu', '.hue(1)'];
        sim.replace('ben', SONG, was, is);
        expect(sim.text(SONG)).toBe(`${typed}.track({ opacity: 0.5 })`);
        expect(await sim.run('ben', SONG)).toBe(sim.text(SONG));
    },
);

it('plays once two controls that move while a first update is checked', async () => {
    const saw = "bass: $saw('c2').lpf($slider('cut', 800, 100, 5000))";
    sim = await createHostSim({ [SONG]: `${saw}\n${KICK}\n` });
    sim.hold();
    const running = sim.run('ana', SONG);
    await new Promise((resolve) => setTimeout(resolve));
    await sim.host.commitControlIntent(gain(3), 'ben');
    await sim.host.commitControlIntent(
        {
            bufferPath: SONG,
            group: ['bass'],
            kind: 'slider',
            label: 'cut',
            value: 1200,
        },
        'ben',
    );
    sim.land();
    expect(await running).toBe(sim.text(SONG));
    expect(await sim.run('ben', SONG)).toBe(sim.text(SONG));
});
