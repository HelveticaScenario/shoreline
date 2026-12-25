// @vitest-environment jsdom

/**
 * Jumping to a peer and following one, between two renderers: a jump lands
 * where the peer's caret is in the shared text and a follow goes where they go,
 * each opening their file, while the peers keep seeing a follower's own caret.
 */

import { expect, it, onTestFinished, vi } from 'vitest';

vi.mock('hyperswarm', async () => ({
    default: (await import('./inMemorySwarm')).InMemorySwarm,
}));
vi.mock('../../../main/session/localNetworkPermission', () => ({
    askForLocalNetwork: () => {},
}));
vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import { startSession } from './sessionFixture';
import { settle, waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const lines = (tag: string) =>
    Array.from({ length: 40 }, (_, i) => `// ${tag} ${i + 1}`).join('\n');

/** A host sharing `main.sl` and a guest, both showing it and each knowing
 *  where in its text the other's caret is. */
async function inSession(): Promise<{ host: Peer; guest: Peer }> {
    const { dispose, guest, host } = await startSession(
        { 'main.sl': lines('main'), 'other.sl': lines('other') },
        'main.sl',
    );
    onTestFinished(dispose);
    await waitFor(
        () =>
            !!cursorOf(host, guest)?.relPos && !!cursorOf(guest, host)?.relPos,
        "each other's cursors",
    );
    return { guest, host };
}

/** Put the host at line 30 of `other.sl`, a tab behind the guest's `main.sl`. */
async function hostInOther(host: Peer, guest: Peer): Promise<void> {
    await host.run(() => host.ui.files.openFile('other.sl'));
    await waitFor(showsOther(host), 'the host shows it');
    caretTo(host, 30);
    await waitFor(
        () =>
            cursorOf(guest, host)?.lineNumber === 30 &&
            guest.ui.files.buffers.length === 2,
        'the guest has the tab and the cursor',
    );
    await settle();
}

/** Where `peer` believes `other`'s cursor is. */
const cursorOf = (peer: Peer, other: Peer) =>
    peer.modules.bridge.getSessionCursors().get(other.snapshot().selfId!);

/** Put `peer`'s caret at the start of `line`. */
const caretTo = (peer: Peer, line: number) =>
    peer.run(() =>
        peer.surface.editor.setPosition({ column: 1, lineNumber: line }),
    );
/** Replace lines `from` to `to` of `main.sl` with `text`, as `peer`. */
const retype = (peer: Peer, from: number, to: number, text: string) => {
    const { model, type } = peer.model('main.sl');
    const at = (lineNumber: number) =>
        model.getOffsetAt({ column: 1, lineNumber });
    type(at(from), text, at(to + 1));
};
const caretLine = (peer: Peer) => peer.surface.selection?.positionLineNumber;
const lastRevealed = (peer: Peer) => peer.surface.revealed.at(-1);

const file = (peer: Peer) => peer.ui.files.activeBufferId?.split('/').at(-1);
const showsOther = (peer: Peer) => () =>
    peer.surface.shown?.text() === lines('other');

const jump = (peer: Peer, other: Peer) =>
    peer.run(() => peer.modules.follow.jumpToPeer(other.snapshot().selfId!));
const follow = (peer: Peer, other: Peer) =>
    peer.run(() => peer.modules.follow.followPeer(other.snapshot().selfId!));
/** Long enough for the next move of a caret to be told at once. */
const pause = () => new Promise((r) => setTimeout(r, 60));
const isFollowing = (peer: Peer) =>
    peer.modules.follow.getFollowedPeerId() !== null;

it("a jump lands at a caret that rests while others' edits move it", async () => {
    const { guest, host } = await inSession();
    caretTo(host, 10);
    host.model('main.sl').type(0, '// new\n');
    await waitFor(
        () => guest.text('main.sl') === host.text('main.sl'),
        'the edit reaches the guest',
    );
    jump(host, guest);
    expect(caretLine(host)).toBe(2);
    expect(caretLine(guest)).toBe(2);
    expect(host.surface.isFocused).toBe(true);
});

it.each<[string, (host: Peer) => void | Promise<void>]>([
    ['shorten the lines around it', (host) => retype(host, 5, 30, '// new\n')],
    // Its line and column stay the same.
    [
        'write as much text over it',
        (host) => retype(host, 1, 40, lines('tune')),
    ],
    [
        'delete all the text and bring it back',
        async (host) => {
            retype(host, 1, 40, '');
            await settle();
            host.run(() => host.modules.bridge.runSessionUndoRedo('undo'));
        },
    ],
    [
        'save the file elsewhere with changes on either side of it',
        (host) =>
            host.manager.syncHostFileFromDisk(
                'main.sl',
                lines('main').replace(/main (2|39)$/gm, 'a longer line $1'),
            ),
    ],
])('a jump lands at a resting caret after others %s', async (_, edit) => {
    const { guest, host } = await inSession();
    caretTo(guest, 20);
    await waitFor(() => cursorOf(host, guest)?.lineNumber === 20, 'the caret');
    await edit(host);
    await settle();
    expect(guest.text('main.sl')).toBe(host.text('main.sl'));
    await vi.waitFor(() => {
        jump(host, guest);
        expect(host.surface.selection).toEqual(guest.surface.selection);
    });
});

it('a jump opens the file the peer is in, or says that it cannot', async () => {
    const { guest, host } = await inSession();
    await hostInOther(host, guest);
    vi.spyOn(guest.api.session, 'openFile').mockRejectedValueOnce(
        new Error('gone'),
    );
    jump(guest, host);
    await waitFor(() => guest.notices.length > 0, 'the failure');
    expect(guest.notices).toEqual(['Failed to open file: other.sl']);
    expect(file(guest)).toBe('main.sl');

    jump(guest, host);
    await waitFor(() => caretLine(guest) === 30, 'the jump');
    expect(file(guest)).toBe('other.sl');
    expect(guest.surface.isFocused).toBe(true);
    expect(guest.notices).toHaveLength(1);
});

it("a follow keeps to the peer's caret, and leaves the follower's own", async () => {
    const { guest, host } = await inSession();
    caretTo(guest, 7);
    await waitFor(() => cursorOf(host, guest)?.lineNumber === 7, 'the caret');
    follow(guest, host);
    caretTo(host, 20);
    const at20 = { column: 1, lineNumber: 20 };
    await waitFor(() => lastRevealed(guest)?.lineNumber === 20, 'their move');

    // Their typing, and undoing it, each told once and at once when they had
    // paused before it.
    await pause();
    const before = guest.surface.revealed.length;
    const { model, type } = host.model('main.sl');
    type(model.getOffsetAt(at20), 'x');
    await waitFor(() => lastRevealed(guest)?.column === 2, 'their typing');
    host.run(() => host.modules.bridge.runSessionUndoRedo('undo'));
    await waitFor(() => lastRevealed(guest)?.column === 1, 'their undo');
    expect(guest.surface.revealed.slice(before)).toEqual([
        { column: 2, lineNumber: 20 },
        at20,
    ]);

    // Another file.
    await host.run(() => host.ui.files.openFile('other.sl'));
    await waitFor(showsOther(guest), 'their other file');
    caretTo(host, 33);
    await waitFor(() => lastRevealed(guest)?.lineNumber === 33, 'their place');
    await settle();
    expect(isFollowing(guest)).toBe(true);
    expect(guest.surface.isFocused).toBe(false);
    expect(cursorOf(host, guest)).toMatchObject({
        filePath: 'main.sl',
        lineNumber: 7,
    });
});

it('a follow shows the file the peer rests in, unless it ends first', async () => {
    const { guest, host } = await inSession();
    await hostInOther(host, guest);
    const load = vi.spyOn(guest.api.session, 'openFile');
    follow(guest, host);
    guest.run(() => guest.modules.follow.releasePeer());
    expect(load).toHaveBeenCalledOnce();
    await load.mock.results[0].value;
    await settle();
    expect(file(guest)).toBe('main.sl');

    follow(guest, host);
    await waitFor(() => lastRevealed(guest)?.lineNumber === 30, 'their caret');
    expect(file(guest)).toBe('other.sl');
});

it("a follow waits for the file's shared text", async () => {
    const { guest, host } = await inSession();
    const { getDocState } = guest.api.session;
    const text = Promise.withResolvers<void>();
    vi.spyOn(guest.api.session, 'getDocState').mockImplementation(
        async (rel) => {
            await text.promise;
            return getDocState(rel);
        },
    );
    await hostInOther(host, guest);
    follow(guest, host);
    await waitFor(showsOther(guest), 'the file');
    await settle();
    const before = guest.surface.revealed.length;
    text.resolve();
    await waitFor(() => guest.surface.revealed.length > before, 'their caret');
    expect(lastRevealed(guest)?.lineNumber).toBe(30);
});

it("a renamed file keeps its follow, and the follower's own caret", async () => {
    const { guest, host } = await inSession();
    caretTo(guest, 7);
    await waitFor(() => cursorOf(host, guest)?.lineNumber === 7, 'the caret');
    follow(guest, host);
    await host.manager.renamePath('main.sl', 'tune.sl');
    await waitFor(
        () =>
            [cursorOf(host, guest), cursorOf(guest, host)].every(
                (cursor) => cursor?.filePath === 'tune.sl',
            ),
        'both cursors in the renamed file',
    );
    await waitFor(() => file(guest) === 'tune.sl', 'the guest shows it');
    expect(guest.ui.files.buffers).toHaveLength(1);
    expect(isFollowing(guest)).toBe(true);
    expect(cursorOf(host, guest)?.lineNumber).toBe(7);
});

it('a window that reloads still knows where the others rest', async () => {
    const { guest, host } = await inSession();
    caretTo(host, 12);
    await waitFor(() => cursorOf(guest, host)?.lineNumber === 12, 'the caret');
    await guest.loadWindow();
    await waitFor(() => guest.text('main.sl') === lines('main'), 'its tab');
    jump(guest, host);
    await waitFor(() => caretLine(guest) === 12, 'the jump');
});
