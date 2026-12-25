/**
 * Everyone in a session knows where everyone else's cursor is: from joining or
 * loading their window on, through a busy connection, and as files are renamed
 * and closed.
 */
import { expect, test, vi } from 'vitest';
import type { SessionCursorEvent } from '../../../shared/sessionTypes';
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

withSessionWorkspace({ 'song.sl': '// song\n' });

const cursors = () => ({
    onCursor: vi.fn<(event: SessionCursorEvent) => void>(),
});
type Person = ReturnType<typeof member<ReturnType<typeof cursors>>>;

const moveTo = ({ manager }: Person, filePath: string, lineNumber: number) =>
    manager.updateLocalCursor({ column: 1, filePath, lineNumber });

/** Where `person` last heard each cursor is, by its owner's name. */
function heard({ manager, onCursor }: Person): Record<string, string> {
    const last = new Map(
        onCursor.mock.calls.map(([{ cursor, peerId }]) => [peerId, cursor]),
    );
    const places: Record<string, string> = {};
    for (const { id, name } of manager.getSnapshot().peers) {
        const cursor = last.get(id);
        if (cursor) {
            places[name] = `${cursor.filePath}:${cursor.lineNumber}`;
        }
    }
    return places;
}

/** The file the host's list of people shows each in, by name. */
const activeFiles = ({ manager }: Person) =>
    Object.fromEntries(
        manager
            .getSnapshot()
            .peers.map(({ activeFile, name }) => [name, activeFile]),
    );

/** A host resting on line 1 of `song.sl` and Ben on line 2 of `songs/a.sl`. */
async function session() {
    const host = await startSession(cursors());
    await host.manager.createFolder('songs');
    await host.manager.writeFileContent('songs/a.sl', '// a\n// b\n');
    await host.manager.openSharedEditor('song.sl');
    await host.manager.openSharedEditor('songs/a.sl');
    const ben = member('Ben', cursors());
    await letIn(host, [ben]);
    moveTo(host, 'song.sl', 1);
    moveTo(ben, 'songs/a.sl', 2);
    await vi.waitFor(() =>
        expect(heard(host)).toEqual({ Ben: 'songs/a.sl:2', Host: 'song.sl:1' }),
    );
    return { ben, host };
}

test('someone who joins hears of the cursors that rest', async () => {
    const { host } = await session();
    const cy = member('Cy', cursors());
    await letIn(host, [cy]);
    await vi.waitFor(() =>
        expect(heard(cy)).toEqual({ Ben: 'songs/a.sl:2', Host: 'song.sl:1' }),
    );
});

test('every move arrives, even through a connection that is behind', async () => {
    const { ben, host } = await session();
    // More at once than a connection takes before it reports it is full.
    const lines = Array.from({ length: 500 }, (_, i) => i + 3);
    for (const [mover, listener] of [
        [host, ben],
        [ben, host],
    ]) {
        listener.onCursor.mockClear();
        for (const line of lines) {
            moveTo(mover, 'song.sl', line);
        }
        await vi.waitFor(() =>
            expect(
                listener.onCursor.mock.calls.map(
                    ([{ cursor }]) => cursor?.lineNumber,
                ),
            ).toEqual(lines),
        );
    }
});

test('a cursor goes with its renamed folder, and is gone with its tab or file', async () => {
    const { ben, host } = await session();
    const cy = member('Cy', { ...cursors(), onPathRenamed: vi.fn() });
    await letIn(host, [cy]);
    await vi.waitFor(() =>
        expect(heard(cy)).toEqual({ Ben: 'songs/a.sl:2', Host: 'song.sl:1' }),
    );

    cy.onCursor.mockClear();
    await host.manager.renamePath('songs', 'tunes');
    await vi.waitFor(() => expect(heard(cy)).toEqual({ Ben: 'tunes/a.sl:2' }));
    // Its file is known by the new path already.
    expect(cy.onCursor).toHaveBeenCalledAfter(cy.onPathRenamed);
    expect(heard(host)).toEqual({ Ben: 'tunes/a.sl:2', Host: 'song.sl:1' });
    expect(activeFiles(host)).toMatchObject({ Ben: 'tunes/a.sl' });

    await ben.manager.closeSharedEditor('tunes/a.sl');
    await vi.waitFor(() => expect(heard(cy)).toEqual({}));
    expect(heard(host)).toEqual({ Host: 'song.sl:1' });
    expect(activeFiles(host).Ben).toBeUndefined();

    moveTo(ben, 'song.sl', 2);
    await vi.waitFor(() => expect(heard(cy)).toEqual({ Ben: 'song.sl:2' }));
    await host.manager.deletePath('song.sl');
    await vi.waitFor(() => expect(heard(cy)).toEqual({}));
    expect(heard(host)).toEqual({});
});

test('a window that loads hears of every cursor still in the session', async () => {
    const { ben, host } = await session();
    const cy = member('Cy', cursors());
    await letIn(host, [cy]);
    moveTo(cy, 'song.sl', 3);
    const everyone = {
        Ben: 'songs/a.sl:2',
        Cy: 'song.sl:3',
        Host: 'song.sl:1',
    };
    await vi.waitFor(() => expect(heard(host)).toEqual(everyone));
    await vi.waitFor(() =>
        expect(heard(ben)).toEqual({ Cy: 'song.sl:3', Host: 'song.sl:1' }),
    );

    host.onCursor.mockClear();
    expect(host.manager.syncWindow()).toEqual(host.manager.getSnapshot());
    expect(heard(host)).toEqual(everyone);

    await cy.manager.leaveSession();
    await vi.waitFor(() =>
        expect(ben.manager.getSnapshot().peers).toHaveLength(2),
    );
    ben.onCursor.mockClear();
    ben.manager.syncWindow();
    expect(
        ben.onCursor.mock.calls.flatMap(([{ cursor }]) => cursor ?? []),
    ).toMatchObject([{ filePath: 'song.sl' }]);

    await ben.manager.leaveSession();
    ben.onCursor.mockClear();
    ben.manager.syncWindow();
    expect(ben.onCursor).not.toHaveBeenCalled();
});
