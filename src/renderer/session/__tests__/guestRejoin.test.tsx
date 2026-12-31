// @vitest-environment jsdom

/**
 * Only the copy of the app that the host let in last comes back without the
 * lobby, and only to that host. Knowing the room code, or what that copy says
 * to come back, is not enough.
 */

import type { Duplex } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('hyperswarm', async () => ({
    default: (await import('./inMemorySwarm')).InMemorySwarm,
}));
vi.mock('../../../main/session/localNetworkPermission', () => ({
    askForLocalNetwork: () => {},
}));
vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import { attachSessionChannels } from '../../../main/session/protocol';
import type { ControlMessage } from '../../../main/session/protocolSchemas';
import { topicFromRoomCode } from '../../../main/session/roomCode';
import { goOffline, goOnline, InMemorySwarm } from './inMemorySwarm';
import { startSession } from './sessionFixture';
import { type Peer, waitFor } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
        await cleanup();
    }
    goOnline();
});

async function inSession(): Promise<{ host: Peer; guest: Peer; room: string }> {
    const peers = await startSession({ 'main.sl': 'a: $saw(1)' }, 'main.sl');
    cleanups.push(peers.dispose);
    return { ...peers, room: peers.guest.snapshot().roomCode! };
}

const loseConnection = async (guest: Peer) => {
    goOffline();
    await waitFor(() => guest.snapshot().reconnecting === true, 'loss');
};

/** Someone else with the room code, and what they are told. */
function stranger(room: string, as: { server: boolean }, hello?: object) {
    const swarm = new InMemorySwarm();
    cleanups.push(() => swarm.destroy());
    const told: ControlMessage[] = [];
    swarm.on('connection', (socket: Duplex) => {
        const channels = attachSessionChannels(socket, {
            acceptsLargeControl: () => true,
            onControl: (msg) => told.push(msg),
            onYjs: () => {},
        });
        if (hello) {
            channels.sendControl({
                name: 'Mallory',
                t0: 1,
                type: 'hello',
                ...hello,
            } as ControlMessage);
        }
    });
    swarm.join(topicFromRoomCode(room), as);
    return told;
}

/** What the guest says to come back. */
const helloOf = (host: Peer) => {
    const { peerRegistry } = (
        host.manager as unknown as {
            active: {
                peerRegistry: {
                    selfId: string;
                    identities: Map<string, unknown>;
                };
            };
        }
    ).active;
    const [guestKey] = peerRegistry.identities.keys();
    return { guestKey, rejoins: peerRegistry.selfId };
};

it('says nothing to another computer that serves the room', async () => {
    const { guest, room } = await inSession();
    await loseConnection(guest);
    const fake = stranger(room, { server: true });
    goOnline();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fake).toEqual([]);
    expect(guest.snapshot()).toMatchObject({
        reconnecting: true,
        status: 'connected',
    });
});

it('does not let someone in who repeats what a guest said', async () => {
    const { guest, host, room } = await inSession();
    await loseConnection(guest);
    await waitFor(() => host.snapshot().peers.length === 1, 'guest gone');
    const hello = helloOf(host);
    goOnline();
    await waitFor(() => guest.snapshot().reconnecting === false, 'return');
    const mallory = stranger(room, { server: false }, hello);
    await waitFor(() => mallory.length > 0, 'an answer');
    expect(mallory[0].type).toBe('joinDenied');
    expect(host.snapshot().peers.map(({ name }) => name)).toEqual([
        'Alice',
        'Bob',
    ]);
    expect(guest.snapshot().status).toBe('connected');
});

it('turns away one the host never let in', async () => {
    const { host, room } = await inSession();
    const { rejoins } = helloOf(host);
    const other = stranger(
        room,
        { server: false },
        { guestKey: 'never-let-in', rejoins },
    );
    await waitFor(() => other.length > 0, 'an answer');
    expect(other[0].type).toBe('joinDenied');
    expect(host.snapshot().peers).toHaveLength(2);
});

it('leaves when the user has joined from another copy meanwhile', async () => {
    const { guest, host, room } = await inSession();
    await loseConnection(guest);
    await waitFor(() => host.snapshot().peers.length === 1, 'guest gone');
    const { guestKey } = helloOf(host);
    const second = stranger(room, { server: false }, { guestKey });
    await waitFor(
        () => (host.snapshot().pendingJoinRequests?.length ?? 0) === 1,
        'the join request',
    );
    host.manager.approveJoinRequest(host.snapshot().pendingJoinRequests![0].id);
    goOnline();
    await waitFor(
        () => guest.snapshot().status === 'disconnected',
        'the first copy to leave',
    );
    expect(guest.snapshot().error).toMatch(/another copy/);
    expect(host.snapshot().peers).toHaveLength(2);
    expect(second.map(({ type }) => type)).not.toContain('joinDenied');
});
