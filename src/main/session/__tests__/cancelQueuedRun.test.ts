/**
 * Cancelling a queued update in a session takes out only the canceller's own
 * runs: everyone else's are queued again, what plays goes on, and the edits
 * taken back are pending again for whoever made them.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    ADA,
    HOST,
    LANDS_IN_MS,
    lastCommand,
    LEAD_NOTE,
    NOTE,
    onceWhileValidating,
    queue,
    SAM,
    settle,
    sim,
    SONG,
    withPlayingSong,
} from './cancelSim';

withPlayingSong();

describe('cancelling a queued update', () => {
    it('goes back to what plays, for every peer', async () => {
        await queue(SAM, NOTE);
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
        await queue(SAM, NOTE);
        sim.cancel(SAM);
        await sim.run(HOST, 'NextBar');
        expect(sim.committedSource()).toContain('c2');
        await sim.run(SAM, 'NextBar');
        expect(sim.committedSource()).toContain('g2');
    });

    it('leaves nothing waiting for the update that is off', async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        onceWhileValidating(() => sim.cancel(SAM));
        await queue(SAM, ["$saw('g2')", "$saw('b2')"]);
        await settle();
        expect(sim.committedSource()).toContain('a4');
        sim.cancel(ADA);
        await settle();
        expect(sim.isAwaiting()).toBe(false);
    });

    it("does nothing to someone else's", async () => {
        await queue(SAM, NOTE);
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
            for (const peer of [first, second]) {
                await queue(peer, peer === SAM ? NOTE : LEAD_NOTE);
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

    it("queues someone else's again for the beat they chose", async () => {
        await queue(SAM, NOTE);
        sim.editReplace(ADA, ...LEAD_NOTE);
        await sim.run(ADA, 'NextBeat');
        sim.cancel(SAM);
        await settle();
        expect(lastCommand()).toMatchObject({
            kind: 'run',
            senderId: ADA,
            trigger: 'NextBeat',
        });
    });

    it.each([
        [230, 'cancelled', 'c2'],
        [200, 'late', 'g2'],
    ])('%i ms before it lands is %s', async (beforeMs, outcome, note) => {
        await queue(SAM, NOTE);
        vi.advanceTimersByTime(LANDS_IN_MS - beforeMs);
        const sent = sim.commands.length;
        expect(sim.cancel(SAM)).toBe(outcome);
        expect(sim.commands).toHaveLength(outcome === 'late' ? sent : sent + 1);
        expect(sim.committedSource()).toContain(note);
    });

    it('finds nothing once it has landed', async () => {
        await queue(SAM, NOTE);
        vi.advanceTimersByTime(LANDS_IN_MS);
        expect(sim.cancel(SAM)).toBe('none');
        expect(sim.committedSource()).toContain('g2');
    });

    it('stops one still being checked', async () => {
        let outcome: string | undefined;
        onceWhileValidating(() => {
            outcome = sim.cancel(SAM);
        });
        expect(await queue(SAM, NOTE)).toEqual({ kind: 'cancelled' });
        expect(outcome).toBe('cancelled');
        expect(sim.committedSource()).toContain('c2');
    });

    it('leaves one that plays at once', async () => {
        sim.holdGuests(true);
        void sim.run(SAM, 'Immediate');
        await vi.waitFor(() => expect(sim.isPreparing()).toBe(true));
        expect(sim.cancel(SAM)).toBe('none');
        expect(sim.isPreparing()).toBe(true);
    });

    it("starts another's over when it is being checked on top", async () => {
        await queue(SAM, NOTE);
        let outcome: string | undefined;
        onceWhileValidating(() => {
            outcome = sim.cancel(SAM);
        });
        await queue(ADA, LEAD_NOTE);
        expect(outcome).toBe('cancelled');
        expect(sim.committedSource()).toContain('c2');
        expect(sim.committedSource()).toContain('a4');
    });

    it("tells whoever's update cannot play without it", async () => {
        await queue(SAM, NOTE);
        await queue(ADA, LEAD_NOTE);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        onceWhileValidating(() => {
            throw new Error('unknown name');
        });
        sim.cancel(SAM);
        await settle();
        warn.mockRestore();
        expect(sim.dropped).toEqual([{ cancelledBy: SAM, senderId: ADA }]);
        expect(sim.committedSource()).toContain('c2');
        expect(sim.committedSource()).toContain('e4');
    });
});
