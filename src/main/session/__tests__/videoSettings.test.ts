import { afterEach, describe, expect, it } from 'vitest';
import { holderOf, movesIn } from '../changes/adding';
import type { State } from '../changes/changes';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const BACK = 'back: $v.osc(10)\n';

describe('a control that adds $v.setMainOpacity', () => {
    const added = '$v.setMainOpacity(0.5)\n';
    const heldBy = (text: string): State => ({
        changes: [{ from: 0, owner: 'ana', text, to: 0 }],
        playing: BACK,
        taken: [],
    });

    it('is one move', () => {
        expect(movesIn(BACK, BACK + added)).toEqual([
            { end: BACK.length, start: BACK.length, text: added },
        ]);
    });

    it('is held by whoever set it anywhere in the patch', () => {
        const state = heldBy('$v.setMainOpacity(0.8)\n');
        expect(holderOf(state, BACK.length, added)).toBe('ana');
    });

    it.each(['$setMainGain(3)\n', '$v.setEndOfChainCb((mix) => mix)\n'])(
        'is held by nobody where someone wrote %j',
        (other) => {
            expect(holderOf(heldBy(other), BACK.length, added)).toBe('');
        },
    );
});

describe('an option that a control adds, once someone made the sound a picture', () => {
    const played = "kick: $eq($sine('c1'), [{ freq: 200 }]).track({ gain: 2 })";
    const state: State = {
        changes: [
            { from: 6, owner: 'ana', text: '$v.scopeXY(', to: 6 },
            {
                from: played.indexOf('.track'),
                owner: 'ana',
                text: ')',
                to: played.length,
            },
        ],
        playing: played,
        taken: [],
    };

    it.each([
        ['is held by them on the track', 'gain: 2', ', pan: 1', 'ana'],
        ['is held by nobody in the sound', 'freq: 200', ', q: 2', ''],
        ['is held by nobody in the sound', 'freq: 200', ', gain: 2', ''],
    ])('%s: %s%s', (_, after, added, holder) => {
        const at = played.indexOf(after) + after.length;
        expect(holderOf(state, at, added)).toBe(holder);
    });
});

describe('the settings of the whole picture', () => {
    let sim: HostSim;
    afterEach(() => sim.host.dispose());

    it('update apart, each with its performer', async () => {
        const played = `${BACK}$v.setMainOpacity(1)\n$v.setEndOfChainCb((mix) => mix.hue(0.1))\n`;
        sim = await createHostSim({ [SONG]: played });
        await sim.run('ana', SONG);
        sim.replace('ana', SONG, 'Opacity(1)', 'Opacity(0.5)');
        sim.replace('ben', SONG, 'hue(0.1)', 'hue(0.4)');
        expect(await sim.run('ben', SONG)).toBe(
            played.replace('hue(0.1)', 'hue(0.4)'),
        );
        expect(await sim.run('ana', SONG)).toBe(sim.text(SONG));
    });
});
