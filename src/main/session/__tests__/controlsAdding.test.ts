import { afterEach, expect, it } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const KICK = "kick: $sine('c1')";

let sim: HostSim;
afterEach(async () => {
    sim.land();
    await sim.host.dispose();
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
