// @vitest-environment jsdom

/**
 * The tabs two peers share: the host opens and closes them, a guest asks it
 * to, and a tab stays on every screen until the host has closed it.
 */

import { readFile } from 'node:fs/promises';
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

import { admitGuest, startSession } from './sessionFixture';
import { createPeers, waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = "bass: $saw('c2')\n";

/** Long enough for any message in flight to cross both IPC hops and the swarm. */
const settle = () => new Promise((r) => setTimeout(r, 20));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
});

async function inSession(): Promise<{ host: Peer; guest: Peer }> {
    const peers = await startSession(
        { 'main.sl': MAIN, 'other.sl': MAIN },
        'main.sl',
    );
    cleanup = peers.dispose;
    return peers;
}

/** Both apps open, before any session. */
async function beforeSession(): Promise<{ host: Peer; guest: Peer }> {
    const peers = await createPeers({ 'main.sl': MAIN });
    cleanup = peers.dispose;
    const { guest, host } = peers;
    await waitFor(() => !!host.ui.files && !!guest.ui.files, 'mount');
    return { guest, host };
}

const tabs = (peer: Peer) =>
    peer.ui.files.buffers.map((b) =>
        b.kind === 'file' ? b.filePath.split('/').at(-1) : b.id,
    );
const requests = (peer: Peer) => peer.snapshot().closeRequests ?? [];
const closeActive = (peer: Peer) =>
    peer.run(() => peer.ui.files.closeBuffer(peer.ui.files.activeBufferId!));

/** The guest types in `main.sl` and asks the host to close it. */
async function askToCloseEdited(host: Peer, guest: Peer): Promise<void> {
    guest.run(() => guest.model('main.sl').type(0, '// '));
    await waitFor(() => host.text('main.sl') === `// ${MAIN}`, 'the edit');
    await closeActive(guest);
    await waitFor(() => requests(host).length === 1, 'the request');
}

describe('a guest closing a tab', () => {
    it('closes the last one for everyone when nothing is unsaved', async () => {
        const { guest, host } = await inSession();
        await closeActive(guest);
        for (const peer of [host, guest]) {
            await waitFor(() => tabs(peer).length === 0, `${peer.name}'s tab`);
        }
        await settle();
        expect(tabs(guest)).toEqual([]);
        expect(guest.notices).toEqual([]);
    });

    it('waits for the host when there are unsaved edits', async () => {
        const { guest, host } = await inSession();
        await askToCloseEdited(host, guest);
        await settle();
        expect(requests(host)).toEqual([{ names: ['Bob'], path: 'main.sl' }]);
        expect(tabs(host)).toEqual(['main.sl']);
        expect(tabs(guest)).toEqual(['main.sl']);
        expect(guest.notices).toEqual(['Asked the host to close main.sl']);
    });

    it('hears when the host keeps it open', async () => {
        const { guest, host } = await inSession();
        await askToCloseEdited(host, guest);
        await host.run(() => host.api.session.declineClose('main.sl'));
        await waitFor(() => guest.notices.length === 2, 'the notice');
        expect(guest.notices.at(-1)).toBe('The host kept main.sl open');
        expect(host.notices).toEqual([]);
        expect(tabs(guest)).toEqual(['main.sl']);
        await waitFor(() => requests(host).length === 0, 'the request ending');
    });

    it('sees it close, with the edits on the disk, on Save', async () => {
        const { guest, host } = await inSession();
        await askToCloseEdited(host, guest);
        await host.run(() =>
            host.ui.files.saveAndClose(host.absPath('main.sl')!),
        );
        for (const peer of [host, guest]) {
            await waitFor(() => tabs(peer).length === 0, `${peer.name}'s tab`);
        }
        const onDisk = `${host.hostWorkspace}/main.sl`;
        expect(await readFile(onDisk, 'utf8')).toBe(`// ${MAIN}`);
        expect(host.notices).toEqual([]);
    });

    it('sees it close, without the edits, on Don’t Save', async () => {
        const { guest, host } = await inSession();
        await askToCloseEdited(host, guest);
        void host.run(() =>
            host.ui.files.discardAndClose(host.absPath('main.sl')!),
        );
        await waitFor(() => tabs(guest).length === 0, 'the guest closing it');
        await waitFor(() => tabs(host).length === 0, 'the host closing it');
        await host.run(() => host.ui.files.openFile('main.sl'));
        await waitFor(() => guest.text('main.sl') !== null, 'it reopening');
        expect(guest.text('main.sl')).toBe(MAIN);
        expect(host.text('main.sl')).toBe(MAIN);
    });
});

it('a tab the host closes while a guest loads it opens on neither', async () => {
    const { guest, host } = await inSession();
    const { session } = guest.api;
    const { openFile } = session;
    let deliver = () => {};
    const delivery = new Promise<void>((resolve) => {
        deliver = resolve;
    });
    const load = vi
        .spyOn(session, 'openFile')
        .mockImplementation(async (rel) => {
            const loaded = await openFile(rel);
            await delivery;
            return loaded;
        });
    await host.run(() => host.ui.files.openFile('other.sl'));
    await waitFor(() => load.mock.calls.length === 1, 'the guest loading it');
    await waitFor(() => tabs(host).length === 2, 'the host showing it');
    await closeActive(host);
    await waitFor(
        () => guest.snapshot().openEditors?.length === 1,
        'the guest hearing it closed',
    );
    deliver();
    await load.mock.results[0].value;
    await settle();
    for (const peer of [host, guest]) {
        expect(tabs(peer)).toEqual(['main.sl']);
    }
});

it('buffers the host opens while its session starts are shared', async () => {
    const { host } = await beforeSession();
    await host.run(() => {
        const started = host.ui.session.host({
            displayName: 'Alice',
            roomCode: 'reef-1234-test',
        });
        host.ui.files.createUntitledFile();
        host.ui.files.createUntitledFile();
        return started;
    });
    await waitFor(
        () => host.snapshot().openEditors?.length === 2,
        'them being shared',
    );
    await settle();
    expect(tabs(host)).toEqual(['untitled-1', 'untitled-2']);
    expect(host.ui.files.activeBufferId).toBe('untitled-2');
});

it('an untitled buffer opened before the session keeps whether it is edited', async () => {
    const { guest, host } = await beforeSession();
    host.run(() => host.ui.files.createUntitledFile());
    await waitFor(() => tabs(host).length === 1, 'the untouched one');
    host.run(() => host.ui.files.createUntitledFile());
    await waitFor(() => host.ui.files.activeBufferId === 'untitled-2', 'two');
    host.run(() => host.ui.files.handlePatchChange("pad: $sine('e3')\n"));
    await waitFor(() => host.ui.files.buffers[1].dirty, 'the edit');
    await admitGuest(host, guest);
    await waitFor(() => tabs(guest).length === 2, 'the guest having both');
    expect(guest.ui.files.buffers.map((b) => b.dirty)).toEqual([false, true]);
    for (const id of ['untitled-1', 'untitled-2']) {
        await guest.run(() => guest.ui.files.closeBuffer(id));
    }
    await waitFor(() => requests(host).length === 1, 'the request');
    expect(requests(host)[0].path).toBe('untitled:2');
    await waitFor(() => tabs(host).length === 1, 'the untouched one closing');
});

it('a new buffer takes no number a file saved from one still has', async () => {
    const { guest, host } = await beforeSession();
    vi.spyOn(host.api.filesystem, 'showSaveDialog').mockResolvedValue(
        'verse.sl',
    );
    host.run(() => host.ui.files.createUntitledFile());
    await waitFor(() => tabs(host).length === 1, 'the untitled one');
    await host.run(() => host.ui.files.saveFile());
    await waitFor(() => tabs(host)[0] === 'verse.sl', 'its save');
    await admitGuest(host, guest);
    guest.run(() => guest.ui.files.createUntitledFile());
    await waitFor(() => tabs(host).length === 2, 'the new one');
    expect(tabs(host)).toEqual(['verse.sl', 'untitled-2']);
});

it('the text of a closed untitled buffer never shows in the next one', async () => {
    const { guest, host } = await inSession();
    const openNew = async (id: string) => {
        guest.run(() => guest.ui.files.createUntitledFile());
        await waitFor(() => tabs(host).includes(id), `the host opening ${id}`);
        await waitFor(() => guest.ui.files.activeBufferId === id, id);
    };
    await openNew('untitled-1');
    const fresh = guest.text('untitled:1');
    guest.run(() => guest.model('untitled:1').type(0, '// old '));
    await waitFor(
        () =>
            host.manager.getDocContent('untitled:1')?.startsWith('// old ') ??
            false,
        'the edit',
    );
    void host.run(() => host.ui.files.discardAndClose('untitled-1'));
    await openNew('untitled-2');
    await settle();
    expect(guest.text('untitled:2')).toBe(fresh);
    expect(host.manager.getDocContent('untitled:2')).toBe(fresh);
});
