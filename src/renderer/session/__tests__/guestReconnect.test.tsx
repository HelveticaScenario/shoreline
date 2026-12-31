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

import type { SessionControlApplyEvent } from '../../../shared/sessionTypes';
import type { HostSession } from '../../../main/session/hostSession';
import type { SessionHostBridge } from '../../../main/session/sessionTypesInternal';
import type { WorkspaceDocStore } from '../../../main/session/workspaceDoc';
import { getBufferId } from '../../app/buffers';
import { goOffline, goOnline } from './inMemorySwarm';
import { startSession } from './sessionFixture';
import { type Peer, waitFor } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = "bass: $saw('c2')\nlead: $sine('e4')\n";
const OTHER = "pad: $tri('e3')\n";
const THIRD = "hat: $noise('white')\n";
const FILES = { 'main.sl': MAIN, 'other.sl': OTHER, 'third.sl': THIRD };

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
    goOnline();
});

async function inSession(files = FILES): Promise<{ host: Peer; guest: Peer }> {
    const peers = await startSession(files, 'main.sl');
    cleanup = peers.dispose;
    return peers;
}

const docsOf = ({ manager }: Peer) =>
    (manager as unknown as { active: { docs: WorkspaceDocStore } }).active.docs;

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
        // An update is refused until then, as it would play the text without them.
        expect(host.manager.getDocContent('main.sl')).toContain("'d2'");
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

    it('keeps what both typed meanwhile in a file that was empty', async () => {
        const peers = await inSession({ ...FILES, 'main.sl': '' });
        const { guest, host } = peers;
        await loseConnection(peers);
        guest.model('main.sl').type(0, '// guest\n');
        host.model('main.sl').type(0, '// host\n');
        await comeBack(peers);
        await waitFor(
            () => /guest[^]*host|host[^]*guest/.test(host.text('main.sl')!),
            'both texts',
        );
        await waitFor(
            () => guest.text('main.sl') === host.text('main.sl'),
            'the same text',
        );
    });

    it('follows a file that was renamed meanwhile, with what it typed there', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        replace(guest, "'c2'", "'d2'");
        await host.manager.renamePath('main.sl', 'song.sl');
        await comeBack(peers);
        await waitFor(
            () => guest.text('song.sl')?.includes("'d2'") === true,
            'the renamed file',
        );
        await waitFor(
            () => host.text('song.sl')?.includes("'d2'") === true,
            'the text on the host',
        );
        expect(guest.text('main.sl')).toBeNull();
    });

    it('has new tabs for files that others took the place of', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await host.run(() => host.ui.files.openFile('other.sl'));
        const tab = (name: string) =>
            guest.ui.files.buffers.find((each) =>
                getBufferId(each).endsWith(name),
            )?.content;
        await waitFor(() => tab('other.sl') === OTHER, 'the tab');
        await host.manager.createUntitledBuffer('// first\n');
        await waitFor(() => tab('untitled-1') !== undefined, 'untitled');

        await loseConnection(peers);
        const made = "pad: $sine('a3')\n";
        await host.manager.deletePath('other.sl');
        await host.manager.writeFileContent('other.sl', made);
        await host.manager.openSharedEditor('other.sl');
        await host.manager.closeSharedEditor('untitled:1', true);
        await host.manager.createUntitledBuffer('// second\n');
        await comeBack(peers);
        await waitFor(() => tab('other.sl') === made, 'the new file');
        await waitFor(
            () => tab('untitled-2') === '// second\n',
            'the new untitled buffer',
        );
        await waitFor(() => tab('untitled-1') === undefined, 'the old one');
    });

    it('is told that it can close no tab until it is back', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        const { closeBuffer, buffers } = guest.ui.files;
        await guest.run(() => closeBuffer(getBufferId(buffers[0])));
        expect(guest.notices).toEqual([
            expect.stringMatching(/^Failed to close main\.sl: .*Not connected/),
        ]);
        expect(guest.ui.files.buffers).toHaveLength(1);

        await comeBack(peers);
        await guest.run(() => closeBuffer(getBufferId(buffers[0])));
        await waitFor(
            () => host.snapshot().openEditors?.length === 0,
            'the close',
        );
    });

    it('closes the last tab, which the host closed meanwhile', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        await host.manager.closeSharedEditor('main.sl', true);
        await comeBack(peers);
        await waitFor(() => guest.ui.files.buffers.length === 0, 'no tabs');
    });

    it('keeps edits the host dropped meanwhile out of the file', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        replace(guest, "'c2'", "'d2'");
        await waitFor(() => host.text('main.sl')!.includes("'d2'"), 'the edit');
        await loseConnection(peers);
        replace(guest, "'e4'", "'g4'");
        await host.manager.closeSharedEditor('main.sl', true);
        await comeBack(peers);
        await host.manager.openSharedEditor('main.sl');
        await waitFor(() => guest.text('main.sl') === MAIN, 'the saved text');
        expect(host.manager.getDocContent('main.sl')).toBe(MAIN);
    });

    it('opens a file that the host opened meanwhile', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        await host.manager.openSharedEditor('third.sl');
        await comeBack(peers);
        await waitFor(
            () => guest.ui.files.buffers.some((b) => b.content === THIRD),
            'the new tab',
        );
    });

    it('refuses an update until the host has what was typed', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        replace(guest, "'c2'", "'d2'");
        const loaded = Promise.withResolvers<void>();
        const { active } = host.manager as unknown as { active: HostSession };
        const load = active.loadFile.bind(active);
        vi.spyOn(active, 'loadFile').mockImplementationOnce(async (path) => {
            await loaded.promise;
            return load(path);
        });
        goOnline();
        await waitFor(() => host.snapshot().peers.length === 2, 'guest back');
        await waitFor(
            () => guest.manager.getSnapshot().peers.length === 2,
            'the welcome',
        );
        const update = () =>
            guest.manager.requestPlaybackRun('main.sl', 'Immediate');
        await expect(update()).rejects.toThrow(/Not connected/);
        loaded.resolve();
        await waitFor(
            () => guest.snapshot().reconnecting === false,
            'every file',
        );
        expect(await update()).toMatchObject({
            source: expect.stringContaining("'d2'"),
        });
    });

    it('tries again when a file could not be opened', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        replace(guest, "'c2'", "'d2'");
        const docs = docsOf(guest);
        const lookUp = vi.spyOn(docsOf(host), 'pathOf');
        lookUp.mockImplementationOnce(() => {
            throw new Error('busy');
        });
        goOnline();
        await waitFor(() => lookUp.mock.calls.length > 0, 'the first try');
        await waitFor(() => host.snapshot().peers.length === 1, 'the hang-up');
        expect(guest.snapshot().reconnecting).toBe(true);
        expect(docs.getContent('main.sl')).toContain("'d2'");
        await comeBack(peers);
        expect(host.manager.getDocContent('main.sl')).toContain("'d2'");
    });

    it('lets go of a button that someone else held down', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        const heard = vi.spyOn(
            (guest.manager as unknown as { bridge: SessionHostBridge }).bridge,
            'onControlApply',
        );
        const press: SessionControlApplyEvent = {
            bufferPath: 'main.sl',
            group: ['hit'],
            kind: 'button',
            label: 'hit',
            mode: 'gate',
            pressed: true,
        };
        host.manager.sendLiveControl(press);
        await waitFor(() => heard.mock.calls.length === 1, 'the press');
        await loseConnection(peers);
        expect(heard).toHaveBeenLastCalledWith({ ...press, pressed: false });
    });

    it('has the name it was given meanwhile', async () => {
        const peers = await inSession();
        const { guest, host } = peers;
        await loseConnection(peers);
        guest.manager.updateDisplayName('Robin');
        await comeBack(peers);
        expect(host.snapshot().peers.map(({ name }) => name)).toEqual([
            'Alice',
            'Robin',
        ]);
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
