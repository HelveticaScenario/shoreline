/**
 * What one person in a session plays reaches everyone else once, under their
 * device's name, and is let go of everywhere when they leave.
 */
import * as fsp from 'node:fs/promises';
import type { DeviceMidiMessage } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import type { SessionHostBridge } from '../sessionTypesInternal';
import {
    letIn,
    member,
    startSession,
    withSessionWorkspace,
} from './sessionMembers';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const noteOn = (note: number, device = 'Launchkey'): DeviceMidiMessage => ({
    data: [0x90, note, 100],
    device,
});

/** An engine that plays what the session brings. */
const engine = () => ({
    playPeerMidi: vi.fn<SessionHostBridge['playPeerMidi']>(),
    releasePeerMidi: vi.fn<SessionHostBridge['releasePeerMidi']>(),
});

async function session() {
    const host = await startSession(engine());
    const [a, b] = ['A', 'B'].map((name) => member(name, engine()));
    await letIn(host, [a, b]);
    await vi.waitFor(() => {
        for (const { manager } of [a, b]) {
            expect(manager.getSnapshot().peers).toHaveLength(3);
        }
    });
    return { a, b, host };
}

type Member = Awaited<ReturnType<typeof session>>['a'];

const idOf = ({ manager }: Member) => manager.getSnapshot().selfId!;

/** Every message played for a peer, in order. */
const played = ({ playPeerMidi }: Member) =>
    playPeerMidi.mock.calls.flatMap(([peerId, messages]) =>
        messages.map((message) => ({ peerId, ...message })),
    );

const notes = (m: Member) => played(m).map(({ data }) => data[1]);

/** What each call to let go of someone's notes was given. */
const released = ({ releasePeerMidi }: Member) => releasePeerMidi.mock.calls;
/** A call that names nobody lets go of everyone's. */
const EVERYONE: [] = [];

describe('MIDI in a session', () => {
    const sample = Buffer.alloc(200_000, 'pad');
    withSessionWorkspace({ 'pad.wav': sample });

    it('reaches everyone but the player, with the device it came from', async () => {
        const { a, b, host } = await session();
        a.manager.sendMidi([noteOn(60), noteOn(64, 'Keystep')]);
        const fromA = [
            { peerId: idOf(a), ...noteOn(60) },
            { peerId: idOf(a), ...noteOn(64, 'Keystep') },
        ];
        await vi.waitFor(() => {
            expect(played(host)).toEqual(fromA);
            expect(played(b)).toEqual(fromA);
        });

        host.manager.sendMidi([noteOn(72)]);
        const fromHost = { peerId: idOf(host), ...noteOn(72) };
        await vi.waitFor(() => {
            expect(played(a)).toEqual([fromHost]);
            expect(played(b)).toEqual([...fromA, fromHost]);
        });
        expect(played(host)).toEqual(fromA);
    });

    it('keeps the order one person played in', async () => {
        const { a, b } = await session();
        const melody = Array.from({ length: 600 }, (_, i) => i % 128);
        for (const at of [0, 300]) {
            const batch = melody.slice(at, at + 300);
            a.manager.sendMidi(batch.map((note) => noteOn(note)));
        }
        await vi.waitFor(() => expect(notes(b)).toHaveLength(melody.length));
        expect(notes(b)).toEqual(melody);
    });

    it('is let go of everywhere when the player leaves', async () => {
        const { a, b, host } = await session();
        const left = idOf(a);
        a.manager.sendMidi([noteOn(60)]);
        await vi.waitFor(() => expect(notes(b)).toEqual([60]));
        await a.manager.leaveSession();
        await vi.waitFor(() => {
            expect(released(host)).toEqual([[left]]);
            expect(released(b)).toEqual([[left]]);
        });
        // The one who left lets go of what everyone else holds.
        expect(released(a)).toEqual([EVERYONE]);
    });

    it('reaches and comes from someone who left and is back', async () => {
        const { a, b, host } = await session();
        const id = idOf(a);
        host.manager.sendMidi([noteOn(60)]);
        await vi.waitFor(() => expect(notes(a)).toEqual([60]));
        await a.manager.leaveSession();
        await letIn(host, [a]);
        expect(idOf(a)).toBe(id);

        host.manager.sendMidi([noteOn(61)]);
        a.manager.sendMidi([noteOn(62)]);
        b.manager.sendMidi([noteOn(63)]);
        await vi.waitFor(() => {
            expect(new Set(notes(a))).toEqual(new Set([60, 61, 63]));
            expect(new Set(notes(b))).toEqual(new Set([60, 61, 62]));
            expect(new Set(notes(host))).toEqual(new Set([62, 63]));
        });
    });

    it('shares the link with a sample a guest downloads', async () => {
        const { a, host } = await session();
        host.manager.sendMidi([noteOn(60)]);
        const file = await a.manager.ensureAssetPath('pad.wav');
        expect(sample.equals(await fsp.readFile(file!))).toBe(true);
        host.manager.sendMidi([noteOn(61)]);
        await vi.waitFor(() => expect(notes(a)).toEqual([60, 61]));
    });

    it('is let go of on every side when the host ends the session', async () => {
        const { a, b, host } = await session();
        // Still on its way when the host lets go of everyone.
        a.manager.sendMidi([noteOn(60)]);
        await host.manager.leaveSession();
        await vi.waitFor(() => {
            for (const m of [a, b, host]) {
                expect(released(m)).toContainEqual(EVERYONE);
            }
        });
        expect(played(host)).toEqual([]);
    });

    it('skips a device whose name is too long to send, and sends the rest', async () => {
        const { a, host } = await session();
        a.manager.sendMidi([noteOn(60, 'x'.repeat(257)), noteOn(61)]);
        await vi.waitFor(() => expect(notes(host)).toEqual([61]));
    });
});
