import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];

const START_MS = 1_000_000;
/** Bar 0 at 120 BPM in 4/4, the start lead after the first run. */
const ORIGIN_MS = START_MS + 220;
const BAR_MS = 2_000;
const atBarMs = (bar: number) => ORIGIN_MS + bar * BAR_MS;

let sim: SessionSim | null = null;

afterEach(() => {
    sim?.dispose();
    sim = null;
    vi.useRealTimers();
});

function edit(peer: string, search: string, replacement: string): void {
    const text = sim!.docText();
    const at = text.indexOf(search);
    expect(at, `"${search}" in ${text}`).toBeGreaterThanOrEqual(0);
    sim!.editAt(peer, at, search.length, replacement);
}

const landing = (command: SessionPlaybackCommand | null | undefined) =>
    command?.kind === 'run'
        ? { atBar: command.atBar, seq: command.seq, source: command.source }
        : command;

/**
 * Playing since bar 0; in bar 2, ana runs a bass edit for the next beat while
 * bo runs a drums edit for the next bar.
 */
async function twoQueuedRuns() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START_MS);
    sim = createSessionSim({
        guestPeerIds: ['ana', 'bo'],
        hostPeerId: 'host',
        initialSource: "bass: $saw('c2')\ndrums: $tr808.kick($`x ~ x ~`)",
        schemas,
    });
    const start = await sim.run('host');
    vi.setSystemTime(atBarMs(2.1));
    edit('ana', "'c2'", "'d2'");
    edit('bo', '`x ~ x ~`', '`x x x ~`');
    const [beat, bar] = await Promise.all([
        sim.run('ana', 'NextBeat'),
        sim.run('bo', 'NextBar'),
    ]);
    return { bar, beat, start };
}

describe('runs two peers queue for different times', () => {
    it('both commit, each at its own bar, and every guest hears them in order', async () => {
        const { bar, beat, start } = await twoQueuedRuns();
        expect(beat.kind).toBe('run');
        expect(bar.kind).toBe('run');
        expect(beat.atBar).toBe(2.25);
        expect(beat.updatedSlots).toEqual(['track:bass']);
        expect(beat.source).toContain("'d2'");
        expect(beat.source).not.toContain('`x x x ~`');
        expect(bar.atBar).toBe(3);
        expect(bar.updatedSlots).toEqual(['track:drums']);
        expect(bar.source).toContain("'d2'");
        expect(bar.source).toContain('`x x x ~`');
        expect(bar.clock.nextOriginBar).toBeUndefined();
        expect(sim!.broadcasts.map(landing)).toEqual(
            [start, beat, bar].map(landing),
        );
    });

    it('a peer joining before either lands applies both after what plays', async () => {
        const { bar, beat, start } = await twoQueuedRuns();
        const join = sim!.joinState();
        expect(landing(join.lastPlayback)).toEqual(landing(start));
        expect(join.pendingPlayback.map(landing)).toEqual(
            [beat, bar].map(landing),
        );
    });

    it('a peer joining between them plays the first and waits for the second', async () => {
        const { bar, beat } = await twoQueuedRuns();
        vi.setSystemTime(atBarMs(2.5));
        const join = sim!.joinState();
        expect(landing(join.lastPlayback)).toEqual(landing(beat));
        expect(join.pendingPlayback.map(landing)).toEqual([landing(bar)]);

        vi.setSystemTime(atBarMs(3.5));
        const late = sim!.joinState();
        expect(landing(late.lastPlayback)).toEqual(landing(bar));
        expect(late.pendingPlayback).toEqual([]);
    });
});
