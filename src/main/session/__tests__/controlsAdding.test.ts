import { afterEach, expect, it } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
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
