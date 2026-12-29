import type { QueuedTrigger } from '@modular/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { barAtHostMs } from '../clockSync';
import { createSessionSim, type SessionSim } from './sessionSim';

const SOURCE = "music: $saw('c2')\nvideo: $sine('c3')\n";
/** Two seconds a bar: 120 BPM in 4/4, the first bar 220 ms after the press. */
const START_MS = 1_000_000;
const ORIGIN_MS = START_MS + 220;
const BAR_MS = 2_000;
const BAR_5_MS = ORIGIN_MS + 5 * BAR_MS;

let sim: SessionSim;

beforeEach(async () => {
    vi.useFakeTimers({ now: START_MS });
    sim = createSessionSim({
        guestPeerIds: ['vj'],
        hostPeerId: 'musician',
        initialSource: SOURCE,
    });
    await sim.run('musician');
});

afterEach(() => {
    sim.dispose();
    vi.useRealTimers();
});

type RunCommand = Extract<SessionPlaybackCommand, { kind: 'run' }>;

/** Runs for `peerId` at `hostMs`, and when that committed. */
async function runAt(peerId: string, hostMs: number, trigger: QueuedTrigger) {
    vi.setSystemTime(hostMs);
    const run = sim.run(peerId, trigger);
    await vi.runAllTimersAsync();
    const command: RunCommand = await run;
    return { command, committedMs: Date.now() };
}

/** The musician's update waits for bar 5, and the VJ has an edit to play. */
async function musicWaitsForBar5() {
    sim.editReplace('musician', "'c2'", "'e2'");
    const { command } = await runAt('musician', BAR_5_MS - 1_500, 'NextBar');
    expect(command.atBar).toBe(5);
    sim.editReplace('vj', "'c3'", "'g3'");
}

describe('an update while another waits for its bar', () => {
    test.each<[QueuedTrigger, number]>([
        ['NextBar', 600],
        ['NextBeat', 1_150],
        ['NextBeat', 600],
    ])('%s lands with it, %d ms before', async (trigger, before) => {
        await musicWaitsForBar5();
        const { command, committedMs } = await runAt(
            'vj',
            BAR_5_MS - before,
            trigger,
        );
        expect(command.atBar).toBe(5);
        expect(committedMs).toBe(BAR_5_MS - before);
        expect(command.source).toContain("'e2'");
        expect(command.source).toContain("'g3'");
    });

    test.each<[QueuedTrigger, number, number]>([
        ['NextBar', 200, 6],
        ['NextBar', 50, 6],
        ['NextBeat', 100, 5.25],
    ])(
        '%s commits only once it has landed, asked %d ms before',
        async (trigger, before, atBar) => {
            await musicWaitsForBar5();
            const { command, committedMs } = await runAt(
                'vj',
                BAR_5_MS - before,
                trigger,
            );
            expect(command.atBar).toBe(atBar);
            expect(committedMs).toBeGreaterThan(BAR_5_MS);
            expect(barAtHostMs(command.clock, committedMs)).toBeLessThan(5.1);
        },
    );

    test('plays at once with Immediate', async () => {
        await musicWaitsForBar5();
        const { command, committedMs } = await runAt(
            'vj',
            BAR_5_MS - 100,
            'Immediate',
        );
        expect(command.atBar).toBeUndefined();
        expect(committedMs).toBe(BAR_5_MS - 100);
    });

    test('is on its own once that has landed', async () => {
        await musicWaitsForBar5();
        const { command, committedMs } = await runAt(
            'vj',
            BAR_5_MS + 300,
            'NextBeat',
        );
        expect(command.atBar).toBe(5.5);
        expect(committedMs).toBe(BAR_5_MS + 300);
    });
});
