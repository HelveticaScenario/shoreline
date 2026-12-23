/**
 * Cancelling a queued update in a session takes out only the canceller's own
 * runs: everyone else's are queued again, what plays goes on, and the edits
 * taken back are pending again for whoever made them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionSim, type SessionSim } from './sessionSim';

const HOST = 'host';
const SAM = 'sam';
const ADA = 'ada';
const SONG = "bass: $saw('c2')\nlead: $sine('e4')\n";
/** From queueing to the next bar, at the default tempo and start lead. */
const LANDS_IN_MS = 2_120;

let sim: SessionSim;
let whileValidating: (() => void) | undefined;

beforeEach(async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    whileValidating = undefined;
    sim = createSessionSim({
        guestPeerIds: [SAM, ADA],
        hostPeerId: HOST,
        initialSource: SONG,
        whileValidating: () => whileValidating?.(),
    });
    await sim.run(HOST);
    vi.advanceTimersByTime(100);
});

afterEach(() => {
    sim.dispose();
    vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const edit = (peer: string, from: string, to: string) =>
    sim.editReplace(peer, from, to);
const lastCommand = () => sim.commands.at(-1)!;

describe('cancelling a queued update', () => {
    it('goes back to what plays, for every peer', async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        expect(sim.cancel(SAM)).toBe('cancelled');
        await settle();

        expect(lastCommand()).toMatchObject({
            clock: { playing: true },
            kind: 'cancel',
            playing: { bufferPath: 'song.sl', seq: 1, source: SONG },
        });
        expect(sim.committedSource()).toBe(SONG);
        expect(sim.docText()).toContain('g2');
        expect(Object.values(sim.claimOwners())).toEqual([SAM]);
    });

    it('leaves the edit to play on the next run', async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        sim.cancel(SAM);
        await sim.run(HOST, 'NextBar');
        expect(sim.committedSource()).toContain('c2');
        await sim.run(SAM, 'NextBar');
        expect(sim.committedSource()).toContain('g2');
    });

    it("does nothing to someone else's", async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        const sent = sim.commands.length;
        expect(sim.cancel(ADA)).toBe('none');
        await settle();
        expect(sim.commands).toHaveLength(sent);
        expect(sim.committedSource()).toContain('g2');
    });

    it.each([
        ['first', SAM, ADA],
        ['last', ADA, SAM],
    ])(
        "queues everyone else's again when it was queued %s",
        async (_order, first, second) => {
            const note = { [SAM]: ['c2', 'g2'], [ADA]: ['e4', 'a4'] } as const;
            for (const peer of [first, second]) {
                const [from, to] = note[peer as keyof typeof note];
                edit(peer, from, to);
                await sim.run(peer, 'NextBar');
            }
            expect(sim.cancel(SAM)).toBe('cancelled');
            await settle();

            expect(lastCommand()).toMatchObject({
                kind: 'run',
                senderId: ADA,
                trigger: 'NextBar',
            });
            expect(sim.committedSource()).toContain('c2');
            expect(sim.committedSource()).toContain('a4');
            expect(Object.values(sim.claimOwners())).toEqual([SAM]);
            expect(sim.dropped).toEqual([]);
        },
    );

    it('is refused once it lands too soon for every peer to hear', async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        vi.advanceTimersByTime(LANDS_IN_MS - 200);
        const sent = sim.commands.length;
        expect(sim.cancel(SAM)).toBe('late');
        expect(sim.commands).toHaveLength(sent);
        expect(sim.committedSource()).toContain('g2');
    });

    it('finds nothing once it has landed', async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        vi.advanceTimersByTime(LANDS_IN_MS);
        expect(sim.cancel(SAM)).toBe('none');
        expect(sim.committedSource()).toContain('g2');
    });

    it('stops one still being checked', async () => {
        edit(SAM, 'c2', 'g2');
        whileValidating = () => {
            whileValidating = undefined;
            expect(sim.cancel(SAM)).toBe('cancelled');
        };
        expect(await sim.run(SAM, 'NextBar')).toEqual({ kind: 'cancelled' });
        expect(sim.committedSource()).toContain('c2');
    });

    it("starts another's over when it is being checked on top", async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        edit(ADA, 'e4', 'a4');
        whileValidating = () => {
            whileValidating = undefined;
            expect(sim.cancel(SAM)).toBe('cancelled');
        };
        await sim.run(ADA, 'NextBar');
        await settle();
        expect(sim.committedSource()).toContain('c2');
        expect(sim.committedSource()).toContain('a4');
    });

    it("tells whoever's update cannot play without it", async () => {
        edit(SAM, 'c2', 'g2');
        await sim.run(SAM, 'NextBar');
        edit(ADA, 'e4', 'a4');
        await sim.run(ADA, 'NextBar');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        whileValidating = () => {
            throw new Error('unknown name');
        };
        sim.cancel(SAM);
        await settle();
        warn.mockRestore();
        expect(sim.dropped).toEqual([
            { cancelledBy: SAM, isPartial: false, senderId: ADA },
        ]);
        expect(sim.committedSource()).toContain('c2');
        expect(sim.committedSource()).toContain('e4');
    });
});
