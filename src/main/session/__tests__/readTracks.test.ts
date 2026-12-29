/**
 * An update that reads a track which someone else has typed and not played asks
 * for theirs, as it does for a `const`, however it names the track.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { SessionNeededEdit } from '../../../shared/sessionTypes';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const PLAYED = "back: $v.osc(3)\nkick: $sine('c1')\n";

let sim: HostSim;
afterEach(async () => {
    await sim.host.dispose();
});

const ask = (peerId: string, accepted: SessionNeededEdit[] = []) =>
    sim.host.requestPlaybackRun(SONG, 'Immediate', accepted, peerId);

/** Adds a line to the end of the song. */
const type = (peerId: string, line: string) =>
    sim.edit(peerId, SONG, (text) => {
        text.insert(text.length, `${line}\n`);
    });

describe.each([
    ['the name of a picture', 'trail: $v.osc(3)', 'glow: trail.hue(0.1)'],
    ['the name of a sound', "lead: $saw('c3')", 'dark: lead.lpf(300)'],
    ['a tap', "lead: $saw('c3')", "dark: $trackTap('lead').lpf(300)"],
    [
        'a bus',
        'verb: $bus((mix) => mix)',
        "lead: $saw('c3').track({ sends: verb })",
    ],
    ['a group of sounds', 'drums: $group()', "hat$drums: $noise('pink')"],
    ['a group of pictures', 'shapes: $v.group()', 'dot$shapes: $v.osc(4)'],
    ['the number of a picture', 'trail$1: $v.osc(3)', 'glow: $v.src(1)'],
])('%s', (_, declares, reads) => {
    const statement = declares.split(/[:$]/)[0];
    const edits = [{ peerId: 'ben', statement }];

    it('is asked for, and plays along once agreed to', async () => {
        sim = await createHostSim({ [SONG]: PLAYED });
        await sim.run('ana', SONG);
        type('ben', declares);
        type('ana', reads);
        expect(await ask('ana')).toEqual({
            edits,
            isUnfinished: false,
            kind: 'needs',
        });
        expect(await ask('ana', edits)).toMatchObject({
            kind: 'run',
            source: sim.text(SONG),
        });
    });

    it('is asked for while it is unfinished', async () => {
        sim = await createHostSim({ [SONG]: PLAYED });
        await sim.run('ana', SONG);
        type('ben', declares.replace(/\)$/, ''));
        sim.edit('ana', SONG, (text) => text.insert(0, `${reads}\n`));
        expect(await ask('ana')).toEqual({
            edits,
            isUnfinished: true,
            kind: 'needs',
        });
    });

    it('is not taken out while the rest still reads it', async () => {
        const line = `${declares}\n`;
        sim = await createHostSim({ [SONG]: `${PLAYED}${line}${reads}\n` });
        await sim.run('ana', SONG);
        sim.replace('ana', SONG, line, '');
        await expect(ask('ana')).rejects.toThrow(
            'which is still used on line 3',
        );
    });

    it('is not asked for where it plays', async () => {
        sim = await createHostSim({ [SONG]: `${PLAYED}${declares}\n` });
        await sim.run('ana', SONG);
        sim.replace('ben', SONG, declares, `${declares}.scope()`);
        type('ana', reads);
        expect(await ask('ana')).toMatchObject({ kind: 'run' });
    });
});

it.each([
    ['a sound', "bass$1: $saw('c2')", 'glow: $v.src(1)'],
    ['a picture with another number', 'trail$2: $v.osc(3)', 'glow: $v.src(1)'],
    ['a const', 'const drums = 1', "hat$drums: $noise('pink')"],
])('%s is not asked for in place of what is read', async (_, other, reads) => {
    sim = await createHostSim({ [SONG]: PLAYED });
    await sim.run('ana', SONG);
    type('ben', other);
    type('ana', reads);
    expect(await ask('ana')).toMatchObject({ kind: 'run' });
});
