/**
 * What one person in a session plays reaches everyone else once, under their
 * device's name, and is let go of everywhere when they leave.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DeviceMidiMessage } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';
import { makeBridge } from './sessionPeerDocs';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const STYLE = codeStyleFromPrettier(resolvePrettierOptions());
const ROOM = 'tide-9876-test';
const EVERYONE = 'everyone';

const noteOn = (note: number, device = 'Launchkey'): DeviceMidiMessage => ({
    data: [0x90, note, 100],
    device,
});

interface Member {
    manager: SessionManager;
    /** Every message played for a peer, in order. */
    played: Array<{ peerId: string } & DeviceMidiMessage>;
    released: string[];
}

let tmp: string;
const members: Member[] = [];

beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-midi-relay-'));
    await fsp.mkdir(path.join(tmp, 'ws'));
});

afterEach(async () => {
    for (const m of members.splice(0).reverse()) {
        await m.manager.leaveSession();
    }
    await fsp.rm(tmp, { force: true, recursive: true });
});

function member(name: string): Member {
    const played: Member['played'] = [];
    const released: string[] = [];
    const manager = new SessionManager({
        ...makeBridge(),
        cacheRoot: path.join(tmp, `${name}-cache`),
        getCodeStyle: () => STYLE,
        getHostWorkspaceRoot: () => path.join(tmp, 'ws'),
        listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
        playPeerMidi: (peerId, messages) =>
            played.push(...messages.map((message) => ({ peerId, ...message }))),
        releasePeerMidi: (peerId) => released.push(peerId ?? EVERYONE),
    });
    const m = { manager, played, released };
    members.push(m);
    return m;
}

async function admit(host: Member, name: string): Promise<Member> {
    const guest = member(name);
    const joined = guest.manager.joinSession({
        displayName: name,
        roomCode: ROOM,
    });
    const requests = () => host.manager.getSnapshot().pendingJoinRequests ?? [];
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    host.manager.approveJoinRequest(requests()[0].id);
    await joined;
    return guest;
}

async function session(): Promise<{ host: Member; a: Member; b: Member }> {
    const host = member('host');
    await host.manager.hostSession({ displayName: 'Host', roomCode: ROOM });
    const a = await admit(host, 'A');
    const b = await admit(host, 'B');
    await vi.waitFor(() =>
        expect(a.manager.getSnapshot().peers).toHaveLength(3),
    );
    return { a, b, host };
}

const idOf = (m: Member) => m.manager.getSnapshot().selfId!;

describe('MIDI in a session', () => {
    it('reaches everyone but the player, with the device it came from', async () => {
        const { a, b, host } = await session();
        a.manager.sendMidi([noteOn(60), noteOn(64, 'Keystep')]);
        const fromA = [
            { peerId: idOf(a), ...noteOn(60) },
            { peerId: idOf(a), ...noteOn(64, 'Keystep') },
        ];
        await vi.waitFor(() => {
            expect(host.played).toEqual(fromA);
            expect(b.played).toEqual(fromA);
        });

        host.manager.sendMidi([noteOn(72)]);
        const fromHost = { peerId: idOf(host), ...noteOn(72) };
        await vi.waitFor(() => {
            expect(a.played).toEqual([fromHost]);
            expect(b.played).toEqual([...fromA, fromHost]);
        });
        expect(host.played).toEqual(fromA);
    });

    it('keeps the order one person played in', async () => {
        const { a, b } = await session();
        const notes = Array.from({ length: 600 }, (_, i) => noteOn(i % 128));
        for (let i = 0; i < notes.length; i += 300) {
            a.manager.sendMidi(notes.slice(i, i + 300));
        }
        await vi.waitFor(() => expect(b.played).toHaveLength(notes.length));
        expect(b.played.map(({ data }) => data)).toEqual(
            notes.map(({ data }) => data),
        );
    });

    it('is let go of everywhere when the player leaves', async () => {
        const { a, b, host } = await session();
        const left = idOf(a);
        a.manager.sendMidi([noteOn(60)]);
        await vi.waitFor(() => expect(b.played).toHaveLength(1));
        await a.manager.leaveSession();
        await vi.waitFor(() => {
            expect(host.released).toEqual([left]);
            expect(b.released).toEqual([left]);
        });
        // The one who left lets go of what everyone else holds.
        expect(a.released).toEqual([EVERYONE]);
    });

    it('is let go of on every side when the host ends the session', async () => {
        const { a, b, host } = await session();
        await host.manager.leaveSession();
        await vi.waitFor(() => {
            for (const m of [a, b, host]) {
                expect(m.released).toContain(EVERYONE);
            }
        });
        a.manager.sendMidi([noteOn(60)]);
        expect(host.played).toEqual([]);
    });

    it('skips a device whose name is too long to send, and sends the rest', async () => {
        const { a, host } = await session();
        a.manager.sendMidi([noteOn(60, 'x'.repeat(257)), noteOn(61)]);
        await vi.waitFor(() =>
            expect(host.played.map(({ data }) => data[1])).toEqual([61]),
        );
    });
});
