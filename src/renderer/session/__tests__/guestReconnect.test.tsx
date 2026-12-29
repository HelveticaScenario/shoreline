// @vitest-environment jsdom

/**
 * A guest that loses the connection stays in the session: it plays on, and its
 * text and the host's come together again once it is back, without the lobby.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('hyperswarm', async () => ({
    default: (await import('./inMemorySwarm')).InMemorySwarm,
}));
vi.mock('../../../main/session/localNetworkPermission', () => ({
    askForLocalNetwork: () => {},
}));
vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import { goOffline, goOnline } from './inMemorySwarm';
import { startSession } from './sessionFixture';
import { type Peer, waitFor } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = "bass: $saw('c2')\nlead: $sine('e4')\n";
const OTHER = "pad: $tri('e3')\n";

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
    goOnline();
});

async function inSession(): Promise<{ host: Peer; guest: Peer }> {
    const peers = await startSession(
        { 'main.sl': MAIN, 'other.sl': OTHER },
        'main.sl',
    );
    cleanup = peers.dispose;
    return peers;
}

const loseConnection = async ({ guest, host }: { guest: Peer; host: Peer }) => {
    goOffline();
    await waitFor(() => guest.snapshot().reconnecting === true, 'loss');
    await waitFor(() => host.snapshot().peers.length === 1, 'guest gone');
};

const comeBack = async ({ guest, host }: { guest: Peer; host: Peer }) => {
    goOnline();
    await waitFor(() => guest.snapshot().reconnecting === false, 'return');
    await waitFor(() => host.snapshot().peers.length === 2, 'guest back');
};

const replace = (peer: Peer, search: string, text: string) => {
    const at = peer.text('main.sl')!.indexOf(search);
    expect(at).not.toBe(-1);
    peer.model('main.sl').type(at, text, at + search.length);
};

describe('a guest that loses the connection', () => {
    it('stays in the session as itself, and both get what was typed meanwhile', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        const { selfId } = guest.snapshot();
        await loseConnection(peers);
        expect(guest.snapshot().status).toBe('connected');
        replace(guest, "'c2'", "'d2'");
        replace(host, "'e4'", "'g4'");

        await comeBack(peers);
        const both = "bass: $saw('d2')\nlead: $sine('g4')\n";
        await waitFor(() => guest.text('main.sl') === both, 'guest text');
        await waitFor(() => host.text('main.sl') === both, 'host text');
        expect(guest.snapshot().selfId).toBe(selfId);
        expect(host.snapshot().pendingJoinRequests).toEqual([]);

        replace(guest, "'d2'", "'f2'");
        await waitFor(
            () => host.text('main.sl')!.includes("'f2'"),
            'later edits',
        );
    });

    it('plays on, and takes up what the host plays by then', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await host.manager.requestPlaybackRun('main.sl', 'Immediate');
        await waitFor(() => guest.playbacks.length === 1, 'the run');
        await loseConnection(peers);
        expect(guest.playbacks).toHaveLength(1);

        replace(host, "'e4'", "'g4'");
        await waitFor(
            () => host.manager.getDocContent('main.sl')!.includes("'g4'"),
            'the edit',
        );
        await host.manager.requestPlaybackRun('main.sl', 'Immediate');
        await comeBack(peers);
        await waitFor(() => guest.playbacks.length === 2, 'the later run');
        expect(guest.playbacks[1]).toMatchObject({
            kind: 'run',
            source: "bass: $saw('c2')\nlead: $sine('g4')\n",
        });

        await loseConnection(peers);
        await host.manager.requestPlaybackStop();
        await comeBack(peers);
        await waitFor(() => guest.playbacks.length === 3, 'the stop');
        expect(guest.playbacks[2].kind).toBe('stop');
    });

    it('loses a file that was deleted and made again, instead of merging the two', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await guest.manager.openFile('other.sl');
        await loseConnection(peers);
        await host.manager.deletePath('other.sl');
        await host.manager.writeFileContent('other.sl', "pad: $sine('a3')\n");
        await comeBack(peers);
        await waitFor(
            () => guest.manager.getDocContent('other.sl') === null,
            'the old file to close',
        );
        const { content } = await guest.manager.openFile('other.sl');
        expect(content).toBe("pad: $sine('a3')\n");
        expect(host.manager.getDocContent('other.sl')).toBe(content);
    });

    it('is told when the session it was in has ended', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        await host.manager.leaveSession();
        await host.manager.hostSession({
            displayName: 'Alice',
            roomCode: guest.snapshot().roomCode!,
        });
        goOnline();
        await waitFor(
            () => guest.snapshot().status === 'disconnected',
            'the end',
        );
        expect(guest.snapshot().error).toMatch(/session has ended/);
        expect(host.snapshot().pendingJoinRequests).toEqual([]);
    });
});
