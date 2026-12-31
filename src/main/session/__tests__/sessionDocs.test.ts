/**
 * The shared text of a session: an edit survives a rename it crosses, an edit
 * written to the host's disk has an author, a guest changes the text but never
 * the host's files, and a peer waiting to be let in can send nothing large.
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { InMemorySwarm } from '../../../renderer/session/__tests__/inMemorySwarm';
import * as controlChunks from '../controlChunks';
import { GuestTransport } from '../guestTransport';
import { attachSessionChannels } from '../protocol';
import { topicFromRoomCode } from '../roomCode';
import type { SessionManager } from '../sessionManager';
import { startSession, withSessionWorkspace } from './sessionMembers';
import { session, SONG, typeAtStart } from './songSession';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const workspace = withSessionWorkspace({ 'song.sl': SONG });

describe('an edit a guest sends while the host renames its file', () => {
    it.each([
        [
            'renamed',
            'song.sl',
            (host: SessionManager) => host.renamePath('song.sl', 'verse.sl'),
        ],
        [
            'an untitled buffer saved to a file',
            'untitled:1',
            (host: SessionManager) =>
                host.promoteUntitled('untitled:1', 'verse.sl', SONG),
        ],
    ])(
        'reaches the host, and so do the edits after it: %s',
        async (_what, file, rename) => {
            const { guest, host } = await session();
            if (file !== 'song.sl') {
                const created = await host.manager.createUntitledBuffer(SONG);
                expect(created.path).toBe(file);
            }
            await guest.manager.openFile(file);

            // The host has renamed the file and the guest has yet to hear of it.
            host.onPathRenamed.mockImplementationOnce(() =>
                typeAtStart(guest.manager, file, '// '),
            );
            await rename(host.manager);
            await vi.waitFor(() =>
                expect(guest.onPathRenamed).toHaveBeenCalled(),
            );
            typeAtStart(guest.manager, 'verse.sl', '// ');

            await vi.waitFor(() =>
                expect(host.manager.getDocContent('verse.sl')).toBe(
                    `// // ${SONG}`,
                ),
            );
        },
    );
});

describe('a change written over the playing buffer', () => {
    const ownersOf = (m: SessionManager) =>
        Object.values(m.getSnapshot().claims?.['song.sl'] ?? {}).map(
            (claim) => claim.peerId,
        );

    it('belongs to the host when another program changed the file', async () => {
        const { host } = await session();
        await host.manager.openFile('song.sl');
        await host.manager.requestPlaybackRun('song.sl', 'Immediate');
        host.manager.syncHostFileFromDisk('song.sl', SONG.replace('c2', 'g2'));
        await vi.waitFor(() =>
            expect(ownersOf(host.manager)).toEqual([
                host.manager.getSnapshot().selfId,
            ]),
        );
    });
});

describe('an untitled number names one buffer for the whole session', () => {
    it.each([
        [
            'closed',
            (host: SessionManager) =>
                host.closeSharedEditor('untitled:1', false),
        ],
        [
            'saved to a file',
            (host: SessionManager) =>
                host.promoteUntitled('untitled:1', 'verse.sl', SONG),
        ],
    ])(
        'a late close of one the host has %s spares the next',
        async (_what, retire) => {
            const { guest, host } = await session();
            await host.manager.createUntitledBuffer(SONG);
            await retire(host.manager);
            const next = await host.manager.createUntitledBuffer(SONG);
            expect(next.path).toBe('untitled:2');

            await guest.manager.requestEditorClose('untitled:1');
            expect(host.manager.getSnapshot().openEditors).toContain(next.path);
            expect(host.manager.getDocContent(next.path)).toBe(SONG);
        },
    );

    it('counts on from the buffers the host starts with', async () => {
        const { manager } = await startSession(
            {},
            {
                initialBuffers: [
                    { content: SONG, path: 'untitled:3', savedContent: SONG },
                ],
            },
        );
        await manager.closeSharedEditor('untitled:3', false);
        const { path: next } = await manager.createUntitledBuffer(SONG);
        expect(next).toBe('untitled:4');
    });

    it('counts on from a file the host saved an untitled buffer to', async () => {
        const { manager } = await startSession({}, { lastUntitled: 7 });
        const { path: next } = await manager.createUntitledBuffer(SONG);
        expect(next).toBe('untitled:8');
    });

    it('a guest opens none that the host has not', async () => {
        const { guest, host } = await session();
        for (const file of ['untitled:1', 'untitled:9007199254740991']) {
            await expect(guest.manager.openSharedEditor(file)).rejects.toThrow(
                'No longer open',
            );
        }
        expect((await host.manager.createUntitledBuffer(SONG)).path).toBe(
            'untitled:1',
        );
    });
});

describe("a guest and the host's files", () => {
    /** Every path under the host's workspace, with each file's content. */
    async function hostDisk(): Promise<Record<string, string | null>> {
        const root = workspace();
        const entries = await fsp.readdir(root, {
            recursive: true,
            withFileTypes: true,
        });
        return Object.fromEntries(
            await Promise.all(
                entries.map(async (entry) => {
                    const full = path.join(entry.parentPath, entry.name);
                    return [
                        path.relative(root, full),
                        entry.isFile()
                            ? await fsp.readFile(full, 'utf8')
                            : null,
                    ] as const;
                }),
            ),
        );
    }

    it.each([
        ['saveFile', { path: 'song.sl' }],
        ['writeFile', { content: 'x', path: 'song.sl' }],
        ['writeFile', { content: 'x', path: 'new.sl' }],
        ['createFolder', { path: 'sets' }],
        ['renamePath', { newPath: 'verse.sl', oldPath: 'song.sl' }],
        ['deletePath', { path: 'song.sl' }],
        [
            'promoteUntitled',
            { content: 'x', filePath: 'new.sl', untitledPath: 'untitled:1' },
        ],
    ])(
        'the host refuses a guest that asks for %s %j',
        async (method, params) => {
            const sent = vi.spyOn(GuestTransport.prototype, 'sendRpc');
            const { guest, host } = await session();
            await guest.manager.createUntitledBuffer(SONG);
            await guest.manager.openFile('song.sl');
            typeAtStart(guest.manager, 'song.sl', '// ');
            await vi.waitFor(() =>
                expect(host.manager.getDocContent('song.sl')).toBe(
                    `// ${SONG}`,
                ),
            );

            const transport = sent.mock.contexts[0] as GuestTransport;
            sent.mockRestore();
            await expect(transport.sendRpc(method, params)).rejects.toThrow();
            expect(await hostDisk()).toEqual({ 'song.sl': SONG });
        },
    );

    it('every file change is refused on the guest itself', async () => {
        const { guest } = await session();
        const { manager } = guest;
        await manager.createUntitledBuffer(SONG);
        for (const change of [
            manager.saveFile('song.sl'),
            manager.writeFileContent('new.sl', SONG),
            manager.createFolder('sets'),
            manager.renamePath('song.sl', 'verse.sl'),
            manager.deletePath('song.sl'),
            manager.promoteUntitled('untitled:1', 'new.sl', SONG),
            manager.closeSharedEditor('untitled:1', false),
        ]) {
            await expect(change).rejects.toThrow('Only the host');
        }
        expect(await hostDisk()).toEqual({ 'song.sl': SONG });
    });

    it('everything a guest may do leaves the files alone', async () => {
        const { guest } = await session();
        const { manager } = guest;
        await manager.openSharedEditor('song.sl');
        await manager.openFile('song.sl');
        typeAtStart(manager, 'song.sl', '// ');
        const { path: untitled } = await manager.createUntitledBuffer(SONG);
        await manager.requestPlaybackRun('song.sl', 'Immediate');
        await manager.commitControlIntent({
            action: { type: 'gain', value: 4 },
            bufferPath: 'song.sl',
            kind: 'mixer',
            trackKey: 'bass',
        });
        await manager.requestPlaybackStop();
        await manager.cancelQueuedUpdate();
        await manager.requestEditorClose('song.sl');
        await manager.requestEditorClose(untitled);
        await manager.leaveSession();
        expect(await hostDisk()).toEqual({ 'song.sl': SONG });
    });

    it("the host's save holds a guest's edits and reaches the guest", async () => {
        const { guest, host } = await session();
        await guest.manager.openFile('song.sl');
        typeAtStart(guest.manager, 'song.sl', '// ');
        const edited = `// ${SONG}`;
        await vi.waitFor(() =>
            expect(host.manager.getDocContent('song.sl')).toBe(edited),
        );
        await host.manager.saveFile('song.sl');
        expect(await hostDisk()).toEqual({ 'song.sl': edited });
        await vi.waitFor(() =>
            expect(guest.onFileSaved).toHaveBeenCalledWith('song.sl', edited),
        );
    });
});

describe('a peer the host has not let in', () => {
    it('cannot make the host unpack a large message', async () => {
        const { manager } = await startSession({});
        const unpacked = vi.spyOn(controlChunks, 'dispatchControlJson');

        const swarm = new InMemorySwarm();
        onTestFinished(() => swarm.destroy());
        swarm.on('connection', (socket: Duplex) => {
            const channels = attachSessionChannels(socket, {
                acceptsLargeControl: () => true,
                onControl: () => {},
                onYjs: () => {},
            });
            // A `hello` too large for one frame travels compressed.
            channels.sendControl({
                guestKey: 'k',
                name: 'x'.repeat(
                    controlChunks.CONTROL_CHUNK_THRESHOLD_BYTES * 2,
                ),
                t0: 1,
                type: 'hello',
            });
            channels.sendControl({
                guestKey: 'k',
                name: 'Stranger',
                t0: 2,
                type: 'hello',
            });
        });
        swarm.join(topicFromRoomCode(manager.getSnapshot().roomCode!), {
            client: true,
            server: false,
        });

        await vi.waitFor(() =>
            expect(manager.getSnapshot().pendingJoinRequests).toHaveLength(1),
        );
        const hellos = unpacked.mock.calls.filter(([raw]) =>
            raw.includes('"hello"'),
        );
        expect(hellos).toHaveLength(1);
        unpacked.mockRestore();
    });
});
