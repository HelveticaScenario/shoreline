/**
 * A tempo that a performer taps moves the clock every peer plays by, at once and
 * from the same place in the bar, and is written in the code for everyone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { barAtHostMs } from '../clockSync';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const at = (bpm: number) => `$setTempo(${bpm})\nbass: $saw('c2')\n`;

let sim: HostSim;
afterEach(async () => {
    sim.land();
    await sim.host.dispose();
});

const tap = (value: number, peer = 'ana') =>
    sim.host.commitControlIntent(
        { bufferPath: SONG, kind: 'tempo', value },
        peer,
    );
const clock = () => sim.host['playback'].getClock();

describe('a tapped tempo', () => {
    it('moves the clock and the code, and tells the guests', async () => {
        sim = await createHostSim({ [SONG]: at(120) });
        await sim.run('ana', SONG);
        const sent = vi.spyOn(sim.host.peerRegistry, 'broadcastControl');
        const before = barAtHostMs(clock(), Date.now());

        expect((await tap(90)).applied).toBe(true);

        expect(clock().tempo).toBe(90);
        expect(barAtHostMs(clock(), Date.now()) - before).toBeLessThan(0.1);
        expect(sim.text(SONG)).toBe(at(90));
        expect(sim.host['playback'].playingSource(SONG)).toBe(at(90));
        expect(sent).toHaveBeenCalledWith({
            clock: expect.objectContaining({ tempo: 90 }),
            type: 'clock',
        });
    });

    it('ends the same for everyone when two tap at once', async () => {
        sim = await createHostSim({ [SONG]: at(120) });
        await sim.run('ana', SONG);
        const sent = vi.spyOn(sim.host.peerRegistry, 'broadcastControl');
        await Promise.all([tap(90), tap(100, 'ben')]);
        const told = sent.mock.calls.flatMap(([message, except]) =>
            message.type === 'controlApply' && message.event.kind === 'tempo'
                ? [[message.event.value, except]]
                : [],
        );
        expect(told).toEqual([
            [90, undefined],
            [100, undefined],
        ]);

        sim.host.onControlApply(
            { bufferPath: SONG, kind: 'tempo', value: 90 },
            'ana',
        );
        expect(clock().tempo).toBe(100);
        expect(sim.text(SONG)).toBe(at(100));
        expect(sim.host['playback'].playingSource(SONG)).toBe(at(100));
    });

    it('is added to a patch that sets none', async () => {
        sim = await createHostSim({ [SONG]: "bass: $saw('c2')\n" });
        await sim.run('ana', SONG);
        await tap(90);
        expect(clock().tempo).toBe(90);
        expect(sim.text(SONG)).toBe("bass: $saw('c2')\n$setTempo(90)\n");
    });

    it('stays in a run that is checked with the tempo before it', async () => {
        sim = await createHostSim({ [SONG]: at(120) });
        sim.hold();
        const running = sim.run('ana', SONG);
        await new Promise((resolve) => setTimeout(resolve));
        await tap(90);
        sim.land();
        expect(await running).toBe(at(90));
        expect(clock().tempo).toBe(90);
    });

    it('leaves everything as it is where the code works it out', async () => {
        const source = "const bpm = 100\n$setTempo(bpm)\nbass: $saw('c2')\n";
        sim = await createHostSim({ [SONG]: source });
        await sim.run('ana', SONG);
        const { tempo } = clock();
        expect(await tap(90)).toEqual({ applied: false, reason: 'missing' });
        expect(clock().tempo).toBe(tempo);
        expect(sim.text(SONG)).toBe(source);
    });

    it('changes only the code while nothing plays', async () => {
        sim = await createHostSim({ [SONG]: at(120) });
        await tap(90);
        expect(clock().tempo).toBe(120);
        expect(sim.text(SONG)).toBe(at(90));
    });

    it('is refused past the tempos a session plays at', async () => {
        sim = await createHostSim({ [SONG]: at(120) });
        expect((await tap(1000)).applied).toBe(false);
        expect(sim.text(SONG)).toBe(at(120));
    });
});
