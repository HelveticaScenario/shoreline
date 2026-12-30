/**
 * An update that waits for its bar can be cancelled by anyone, for everyone:
 * what played goes on, and the edits the update had are pending again.
 */
import type { ModuleSchema } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const SONG = "bass: $saw('c2')\nlead: $sine('e4')";
const OTHER = 'other.sl';
const BAR_MS = 2_000;

let sim: SessionSim;
let started = 0;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    sim = createSessionSim({
        guestPeerIds: ['ana', 'ben'],
        hostPeerId: 'host',
        initialSource: SONG,
        otherFiles: { [OTHER]: "kick: $saw('c1')" },
        schemas,
    });
    await sim.run('host');
    started = sim.clock().originHostMs;
    vi.setSystemTime(started + 4 * BAR_MS + 200);
});

afterEach(() => {
    sim.dispose();
    vi.useRealTimers();
});

function edit(peer: string, search: string, replacement: string): void {
    const at = sim.docText().indexOf(search);
    expect(at).not.toBe(-1);
    sim.editAt(peer, at, search.length, replacement);
}

describe('cancelling an update that waits for its bar', () => {
    it('leaves what played, and the edits pending with those made since', async () => {
        edit('ana', "'c2'", "'d2'");
        await sim.run('ana', 'NextBar');
        expect(sim.committedSource()).toContain("'d2'");
        expect(sim.claimOwners()).toEqual({});
        edit('ben', "'e4'", "'g4'");

        expect(sim.cancelQueued('ben')).toBe(true);
        expect(sim.committedSource()).toBe(SONG);
        expect(sim.docText()).toBe("bass: $saw('d2')\nlead: $sine('g4')");
        expect(sim.claimOwners()).toEqual({
            'track:bass::saw.freq': 'ana',
            'track:lead::sine.freq': 'ben',
        });
        await sim.run('ben', 'NextBar');
        expect(sim.committedSource()).toBe(
            "bass: $saw('c2')\nlead: $sine('g4')",
        );
        expect(sim.claimOwners()).toEqual({ 'track:bass::saw.freq': 'ana' });
    });

    it('cancels all that lands together', async () => {
        edit('ana', "'c2'", "'d2'");
        await sim.run('ana', 'NextBar');
        edit('ben', "'e4'", "'g4'");
        await sim.run('ben', 'NextBar');
        expect(sim.cancelQueued('host')).toBe(true);
        expect(sim.committedSource()).toBe(SONG);
        expect(sim.claimOwners()).toEqual({
            'track:bass::saw.freq': 'ana',
            'track:lead::sine.freq': 'ben',
        });
        expect(sim.cancelQueued('host')).toBe(false);
    });

    it('keeps the tempo and the bars that played', async () => {
        const before = sim.clock();
        edit('ana', 'bass:', '$setTempo(90)\nbass:');
        await sim.run('ana', 'NextBar');
        expect(sim.cancelQueued('ana')).toBe(true);
        vi.setSystemTime(started + 7 * BAR_MS);
        expect(sim.clock()).toEqual(before);
    });

    it('goes back to the buffer it would have replaced', async () => {
        edit('ana', "'c2'", "'d2'");
        await sim.ask('ben', 'NextBar', [], OTHER);
        expect(sim.committedSource()).toContain('kick');
        expect(sim.claimOwners()).toEqual({});
        edit('ben', "'e4'", "'g4'");
        expect(sim.cancelQueued('ana')).toBe(true);
        expect(sim.committedSource()).toBe(SONG);
        expect(sim.claimOwners()).toEqual({
            'track:bass::saw.freq': 'ana',
            'track:lead::sine.freq': 'ben',
        });
    });

    it('is too late once peers could not all hear of it, or it plays', async () => {
        edit('ana', "'c2'", "'d2'");
        await sim.run('ana', 'NextBar');
        vi.setSystemTime(started + 5 * BAR_MS - 100);
        expect(sim.cancelQueued('ana')).toBe(false);
        vi.setSystemTime(started + 5 * BAR_MS + 100);
        expect(sim.cancelQueued('ana')).toBe(false);
        expect(sim.committedSource()).toContain("'d2'");
        edit('ben', "'e4'", "'g4'");
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'ben' });
    });
});

describe('an update still being prepared', () => {
    it("is cancelled by its performer, before the one that waits, and not by others' cancel", async () => {
        const check = Promise.withResolvers<void>();
        sim.dispose();
        let checks = 0;
        sim = createSessionSim({
            guestPeerIds: ['ana', 'ben'],
            hostPeerId: 'host',
            initialSource: SONG,
            schemas,
            whileValidating: () =>
                ++checks === 3 ? check.promise : Promise.resolve(),
        });
        await sim.run('host');
        vi.setSystemTime(sim.clock().originHostMs + 4 * BAR_MS + 200);
        edit('ana', "'c2'", "'d2'");
        await sim.run('ana', 'NextBar');

        edit('ben', "'e4'", "'g4'");
        const preparing = sim.ask('ben', 'NextBar');
        await vi.waitFor(() => expect(checks).toBe(3));
        expect(sim.cancelQueued('ben')).toBe(true);
        check.resolve();
        await expect(preparing).resolves.toEqual({ kind: 'cancelled' });
        expect(sim.committedSource()).toContain("'d2'");
    });

    it('is made again without the edits of one cancelled meanwhile', async () => {
        const check = Promise.withResolvers<void>();
        sim.dispose();
        let checks = 0;
        sim = createSessionSim({
            guestPeerIds: ['ana', 'ben'],
            hostPeerId: 'host',
            initialSource: SONG,
            schemas,
            whileValidating: () =>
                ++checks === 3 ? check.promise : Promise.resolve(),
        });
        await sim.run('host');
        vi.setSystemTime(sim.clock().originHostMs + 4 * BAR_MS + 200);
        edit('ana', "'c2'", "'d2'");
        await sim.run('ana', 'NextBar');

        edit('ben', "'e4'", "'g4'");
        const preparing = sim.ask('ben', 'NextBar');
        await vi.waitFor(() => expect(checks).toBe(3));
        expect(sim.cancelQueued('ana')).toBe(true);
        check.resolve();
        await preparing;
        expect(sim.committedSource()).toBe(
            "bass: $saw('c2')\nlead: $sine('g4')",
        );
        expect(sim.claimOwners()).toEqual({ 'track:bass::saw.freq': 'ana' });
    });
});
