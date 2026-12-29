/**
 * A run on its way lands with every control as it was last left, whoever moved
 * it and whichever way the host hears of it, so what every peer then plays is
 * the text that they see.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const patch = ({ cut = '800', gain = '4', isOn = 'false' }) =>
    `const on = $toggleBtn('on', ${isOn})
bass: $saw('c2').lpf($slider('cut', ${cut}, 100, 5000)).mul(on).track({ gain: ${gain} })
kick: $sine('c1')
back: $v.osc(9).track({ opacity: 0.5 })`;

const CONTROLS = {
    'a fader': {
        from: 'gain: 4 }',
        intent: {
            action: { type: 'gain', value: 3 },
            bufferPath: SONG,
            kind: 'mixer',
            trackKey: 'bass',
        },
        to: 'gain: 3 }',
    },
    "a picture's fader": {
        from: 'opacity: 0.5 }',
        intent: {
            action: { level: 'opacity', type: 'video', value: 0.75 },
            bufferPath: SONG,
            kind: 'mixer',
            trackKey: 'back',
        },
        to: 'opacity: 0.75 }',
    },
    'a slider': {
        from: "'cut', 800",
        intent: {
            bufferPath: SONG,
            group: ['bass'],
            kind: 'slider',
            label: 'cut',
            value: 1200,
        },
        to: "'cut', 1200",
    },
    'a toggle': {
        from: "'on', false",
        intent: {
            bufferPath: SONG,
            group: ['on'],
            kind: 'button',
            label: 'on',
            pressed: true,
        },
        to: "'on', true",
    },
} satisfies Record<
    string,
    { from: string; to: string; intent: SemanticControlIntent }
>;
type Control = (typeof CONTROLS)[keyof typeof CONTROLS];

let sim: HostSim;
afterEach(async () => {
    sim.land();
    await sim.host.dispose();
});

/** The ways the host hears that a control moved. */
const WAYS = {
    'a commit': async (mover: string, { intent }: Control) => {
        await sim.host.commitControlIntent(intent, mover);
    },
    'an event': async (mover: string, { from, intent, to }: Control) => {
        sim.host.onControlApply(
            intent.kind === 'button' ? { ...intent, mode: 'toggle' } : intent,
            mover,
        );
        sim.replace(mover, SONG, from, to, 'control');
    },
};

const MOVERS = [
    ['who asked for it', () => 'ana'],
    ['another guest', () => 'ben'],
    ['the host', () => sim.hostId],
] as const;

describe.each(MOVERS)('a control that %s moves during a run', (_, mover) => {
    const ways = Object.keys(WAYS) as (keyof typeof WAYS)[];
    const controls = Object.keys(CONTROLS) as (keyof typeof CONTROLS)[];
    const cases = controls.flatMap((name) =>
        ways.map((way) => [name, way] as const),
    );

    /** Moves a control while a run that `ana` asked for is on its way. */
    const moveDuringRun = async (move: () => Promise<void> | void) => {
        sim.hold();
        const running = sim.run('ana', SONG);
        await new Promise((resolve) => setTimeout(resolve));
        await move();
        sim.land();
        return running;
    };

    it.each(cases)(
        'plays in the first run of a file: %s, by %s',
        async (name, way) => {
            sim = await createHostSim({ [SONG]: patch({}) });
            const control = CONTROLS[name];
            const played = await moveDuringRun(() =>
                WAYS[way](mover(), control),
            );
            expect(played).toContain(control.to);
            expect(played).toBe(sim.text(SONG));
            expect(sim.owners(SONG)).toEqual([]);
        },
    );

    it.each(cases)(
        'plays at the value that plays already: %s, by %s',
        async (name, way) => {
            const control = CONTROLS[name];
            const { from, to } = control;
            sim = await createHostSim({ [SONG]: patch({}).replace(from, to) });
            await sim.run('ana', SONG);
            sim.replace('ana', SONG, to, from);
            const played = await moveDuringRun(() =>
                WAYS[way](mover(), control),
            );
            expect(played).toBe(patch({}).replace(from, to));
            expect(played).toBe(sim.text(SONG));
            expect(sim.owners(SONG)).toEqual([]);
        },
    );

    it('plays when only the text says that a slider moved', async () => {
        sim = await createHostSim({ [SONG]: patch({}) });
        const { from, to } = CONTROLS['a slider'];
        const played = await moveDuringRun(() =>
            sim.replace(mover(), SONG, from, to, 'control'),
        );
        expect(played).toBe(patch({ cut: '1200' }));
        expect(sim.owners(SONG)).toEqual([]);
    });

    it('plays when it is a toggle that its performer does not hear yet', async () => {
        sim = await createHostSim({ [SONG]: patch({}) });
        const { intent } = CONTROLS['a toggle'];
        const played = await moveDuringRun(async () => {
            await sim.host.commitControlIntent(
                { ...intent, codeOnly: true },
                mover(),
            );
        });
        expect(played).toBe(patch({ isOn: 'true' }));
        expect(sim.owners(SONG)).toEqual([]);
    });

    it('plays when the text has the value already', async () => {
        sim = await createHostSim({ [SONG]: patch({}) });
        const { from, intent, to } = CONTROLS['a toggle'];
        const played = await moveDuringRun(async () => {
            sim.replace(mover(), SONG, from, to);
            await sim.host.commitControlIntent(intent, mover());
        });
        expect(played).toBe(patch({ isOn: 'true' }));
        expect(sim.owners(SONG)).toEqual([]);
    });
});

describe('a control that moves while a run waits for another', () => {
    /** Moves a control while a run by `ana` waits for one of `other.sl`. */
    const moveWhileQueued = async (way: keyof typeof WAYS, name: string) => {
        sim.hold();
        const first = sim.run('ben', 'other.sl');
        const queued = sim.run('ana', SONG);
        await new Promise((resolve) => setTimeout(resolve));
        await WAYS[way]('cat', CONTROLS[name as keyof typeof CONTROLS]);
        sim.land();
        await first;
        return queued;
    };
    const cases = Object.keys(CONTROLS).flatMap((name) =>
        (Object.keys(WAYS) as (keyof typeof WAYS)[]).map(
            (way) => [name, way] as const,
        ),
    );

    it.each(cases)('plays in it: %s, by %s', async (name, way) => {
        sim = await createHostSim({ 'other.sl': patch({}), [SONG]: patch({}) });
        const played = await moveWhileQueued(way, name);
        expect(played).toBe(sim.text(SONG));
        expect(played).toContain(CONTROLS[name as keyof typeof CONTROLS].to);
        expect(sim.owners(SONG)).toEqual([]);
    });

    it.each(cases)(
        "plays in it and stays in its author's code: %s, by %s",
        async (name, way) => {
            sim = await createHostSim({
                'other.sl': patch({}),
                [SONG]: "kick: $sine('c1')",
            });
            await sim.run('ana', SONG);
            sim.replace('ana', SONG, "kick: $sine('c1')", patch({}));
            const played = await moveWhileQueued(way, name);
            expect(played).toBe(sim.text(SONG));
            expect(sim.owners(SONG)).toEqual([]);
        },
    );
});

describe("a control's move that is undone during a run", () => {
    it.each(['a slider', 'a fader'] as const)(
        'waits for the update of who undid it: %s',
        async (name) => {
            sim = await createHostSim({ [SONG]: patch({}) });
            const { from, to } = CONTROLS[name];
            await sim.run('ana', SONG);
            await WAYS['an event']('ben', CONTROLS[name]);
            const moved = sim.text(SONG);
            sim.hold();
            const running = sim.run('ana', SONG);
            await new Promise((resolve) => setTimeout(resolve));
            sim.replace('ben', SONG, to, from, 'control');
            sim.land();
            expect(await running).toBe(moved);
            expect(sim.owners(SONG)).toEqual(['ben']);
            expect(await sim.run('ben', SONG)).toBe(patch({}));
        },
    );
});

describe('a control that moves during a run of another file', () => {
    it('stays out of the run and plays where it is heard', async () => {
        sim = await createHostSim({ 'next.sl': patch({}), [SONG]: patch({}) });
        await sim.run('ana', SONG);
        sim.hold();
        const running = sim.run('ana', 'next.sl');
        await new Promise((resolve) => setTimeout(resolve));
        await WAYS['a commit']('ben', CONTROLS['a fader']);
        sim.land();
        expect(await running).toBe(patch({}));
        expect(sim.text(SONG)).toBe(patch({ gain: '3' }));
    });
});

describe('a toggle clicked while the update that has it waits for its bar', () => {
    it('is an edit of whoever clicked it, as it is not heard', async () => {
        sim = await createHostSim({ 'next.sl': patch({}), [SONG]: patch({}) });
        await sim.run('ana', SONG);
        await sim.run('ana', 'next.sl', 'NextBar');
        await sim.host.commitControlIntent(
            {
                ...CONTROLS['a toggle'].intent,
                bufferPath: 'next.sl',
                codeOnly: true,
            },
            'ben',
        );
        expect(sim.text('next.sl')).toBe(patch({ isOn: 'true' }));
        expect(sim.owners('next.sl')).toEqual(['ben']);
        expect(await sim.run('ana', 'next.sl')).toBe(patch({}));
        expect(await sim.run('ben', 'next.sl')).toBe(patch({ isOn: 'true' }));
    });
});

describe('code typed during a run', () => {
    it('stays out of it, and leaves a slider typed there to its author', async () => {
        sim = await createHostSim({ [SONG]: patch({}) });
        sim.hold();
        const running = sim.run('ana', SONG);
        await new Promise((resolve) => setTimeout(resolve));
        sim.replace('ben', SONG, "'cut', 800", "'cut', 1200");
        sim.land();
        expect(await running).toBe(patch({}));
        expect(new Set(sim.owners(SONG))).toEqual(new Set(['ben']));
    });
});
