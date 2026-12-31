/**
 * Closing a tab in a session: a guest asks, the host closes it for everyone,
 * and no unsaved edit goes without the host's user choosing so.
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { letIn, member, withSessionWorkspace } from './sessionMembers';
import {
    listener,
    session,
    SONG,
    typeAtStart,
    type Member,
} from './songSession';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const workspace = withSessionWorkspace({ 'song.sl': SONG });

const openIn = ({ manager }: Member) => manager.getSnapshot().openEditors;

/** `guest` opens `file` as a tab and types in it. */
async function edit(guest: Member, host: Member, file = 'song.sl') {
    await guest.manager.openSharedEditor(file);
    await guest.manager.openFile(file);
    typeAtStart(guest.manager, file, '// ');
    await vi.waitFor(() =>
        expect(host.manager.getDocContent(file)).toBe(`// ${SONG}`),
    );
}

describe('a guest asks the host to close a tab', () => {
    /** A session whose guest has typed into `song.sl` and an untitled buffer. */
    async function edited() {
        const { guest, host } = await session();
        const { path: untitled } =
            await guest.manager.createUntitledBuffer(SONG);
        for (const file of ['song.sl', untitled]) {
            await edit(guest, host, file);
        }
        return { guest, host };
    }
    const requests = ({ manager }: Member) =>
        manager.getSnapshot().closeRequests;

    it('one without unsaved edits closes for everyone', async () => {
        const { guest, host } = await session();
        await guest.manager.openSharedEditor('song.sl');
        const { path: untitled } =
            await guest.manager.createUntitledBuffer(SONG);
        for (const file of ['song.sl', untitled]) {
            expect(await guest.manager.requestEditorClose(file)).toBe(false);
        }
        expect(openIn(host)).toEqual([]);
        expect(openIn(guest)).toEqual([]);
        expect(requests(host)).toEqual([]);
    });

    it.each(['song.sl', 'untitled:1'])(
        'the host is asked once about %s, which stays open',
        async (file) => {
            const { guest, host } = await edited();
            expect(await guest.manager.requestEditorClose(file)).toBe(true);
            expect(await guest.manager.requestEditorClose(file)).toBe(true);
            expect(requests(host)).toEqual([{ names: ['Guest'], path: file }]);
            expect(openIn(host)).toContain(file);
            expect(openIn(guest)).toContain(file);

            host.manager.declineClose(file);
            await vi.waitFor(() =>
                expect(guest.onNotice).toHaveBeenCalledWith({
                    kind: 'closeDeclined',
                    path: file,
                }),
            );
            expect(host.onNotice).not.toHaveBeenCalled();
            expect(requests(host)).toEqual([]);
            expect(openIn(host)).toContain(file);
        },
    );

    it('nobody else hears that the host kept it', async () => {
        const { guest, host } = await edited();
        const other = member('Other', listener());
        await letIn(host, [other]);
        await guest.manager.requestEditorClose('song.sl');
        host.manager.declineClose('song.sl');
        await vi.waitFor(() => expect(guest.onNotice).toHaveBeenCalled());
        // The host's answer to this follows whatever it sent before.
        await other.manager.openSharedEditor('song.sl');
        expect(other.onNotice).not.toHaveBeenCalled();
    });

    it('the request goes with a file the host deletes', async () => {
        const { guest, host } = await edited();
        await guest.manager.requestEditorClose('song.sl');
        await host.manager.deletePath('song.sl');
        expect(requests(host)).toEqual([]);
    });

    it('the edits go when the host closes it without saving', async () => {
        const { guest, host } = await edited();
        await guest.manager.requestEditorClose('song.sl');
        await host.manager.closeSharedEditor('song.sl', true);
        expect(requests(host)).toEqual([]);
        await vi.waitFor(() => expect(openIn(guest)).toEqual(['untitled:1']));
        expect(await host.manager.openFile('song.sl')).toMatchObject({
            content: SONG,
            savedContent: SONG,
        });
        await vi.waitFor(() =>
            expect(guest.manager.getDocContent('song.sl')).toBe(SONG),
        );
    });

    it('the request follows an untitled buffer the host saves', async () => {
        const { guest, host } = await edited();
        await guest.manager.requestEditorClose('untitled:1');
        await host.manager.promoteUntitled('untitled:1', 'verse.sl', SONG);
        expect(requests(host)).toEqual([
            { names: ['Guest'], path: 'verse.sl' },
        ]);
        await host.manager.closeSharedEditor('verse.sl', false);
        expect(requests(host)).toEqual([]);
        expect(guest.onNotice).not.toHaveBeenCalled();
    });

    it('the request shows the name the guest goes by', async () => {
        const { guest, host } = await edited();
        await guest.manager.requestEditorClose('song.sl');
        guest.manager.updateDisplayName('Robin');
        await vi.waitFor(() =>
            expect(requests(host)).toEqual([
                { names: ['Robin'], path: 'song.sl' },
            ]),
        );
        await guest.manager.leaveSession();
        await vi.waitFor(() =>
            expect(host.manager.getSnapshot().peers).toHaveLength(1),
        );
        expect(requests(host)).toEqual([{ names: ['Robin'], path: 'song.sl' }]);
    });

    it('an untitled buffer emptied out closes at once', async () => {
        const { guest, host } = await session();
        const { path: untitled } =
            await guest.manager.createUntitledBuffer('\n');
        typeAtStart(guest.manager, untitled, '  \n');
        await vi.waitFor(() =>
            expect(host.manager.getDocContent(untitled)).toBe('  \n\n'),
        );
        expect(await guest.manager.requestEditorClose(untitled)).toBe(false);
        expect(openIn(host)).toEqual([]);
    });

    it('an untitled buffer that plays stops for everyone as it closes', async () => {
        const { guest, host } = await session();
        const { path: untitled } = await guest.manager.createUntitledBuffer('');
        await host.manager.requestPlaybackRun(untitled, 'Immediate');
        await guest.manager.requestEditorClose(untitled);
        for (const { onPlaybackCommand } of [host, guest]) {
            await vi.waitFor(() =>
                expect(onPlaybackCommand.mock.lastCall?.[0].kind).toBe('stop'),
            );
        }
    });
});

describe('the host closing a tab', () => {
    const song = () => path.join(workspace(), 'song.sl');

    it('keeps edits typed since the host chose to save', async () => {
        const { guest, host } = await session();
        await guest.manager.openSharedEditor('song.sl');
        await guest.manager.openFile('song.sl');
        await host.manager.saveFile('song.sl');
        typeAtStart(guest.manager, 'song.sl', '// ');
        await vi.waitFor(() =>
            expect(host.manager.getDocContent('song.sl')).toBe(`// ${SONG}`),
        );
        expect(await host.manager.closeSharedEditor('song.sl', false)).toBe(
            false,
        );
        expect(host.manager.getSnapshot().openEditors).toEqual(['song.sl']);
        expect(host.manager.getDocContent('song.sl')).toBe(`// ${SONG}`);
    });

    it('a guest’s last keystroke goes with the edits it drops', async () => {
        const { guest, host } = await session();
        await edit(guest, host);
        await host.manager.closeSharedEditor('song.sl', true);
        typeAtStart(guest.manager, 'song.sl', '/* late */ ');
        await vi.waitFor(() =>
            expect(host.manager.getDocContent('song.sl')).toContain('late'),
        );
        guest.manager.closeFile('song.sl');
        expect(await guest.manager.openFile('song.sl')).toMatchObject({
            content: SONG,
            savedContent: SONG,
        });
        expect(host.manager.getDocContent('song.sl')).toBe(SONG);
    });

    it('dropped edits stay out of a file renamed since', async () => {
        const { guest, host } = await session();
        await edit(guest, host);
        await host.manager.closeSharedEditor('song.sl', true);
        await host.manager.renamePath('song.sl', 'verse.sl');
        await vi.waitFor(() =>
            expect(guest.manager.getDocContent('verse.sl')).toBe(SONG),
        );
        typeAtStart(guest.manager, 'verse.sl', '/* late */ ');
        await vi.waitFor(() =>
            expect(host.manager.getDocContent('verse.sl')).toContain('late'),
        );
        expect(await host.manager.openFile('verse.sl')).toMatchObject({
            content: SONG,
        });
    });

    it('a new file where one was dropped keeps what is typed in it', async () => {
        const { guest, host } = await session();
        await edit(guest, host);
        await host.manager.closeSharedEditor('song.sl', true);
        await host.manager.renamePath('song.sl', 'verse.sl');
        await host.manager.writeFileContent('song.sl', SONG);
        await guest.manager.openFile('song.sl');
        typeAtStart(guest.manager, 'song.sl', '// ');
        await vi.waitFor(() =>
            expect(host.manager.getDocContent('song.sl')).toBe(`// ${SONG}`),
        );
        expect(await host.manager.openFile('song.sl')).toMatchObject({
            content: `// ${SONG}`,
        });
    });

    it('everyone hears what another program wrote to it', async () => {
        const { guest, host } = await session();
        await host.manager.openSharedEditor('song.sl');
        await guest.manager.openFile('song.sl');
        const newer = SONG.replace('c2', 'g2');
        host.manager.syncHostFileFromDisk('song.sl', newer);
        expect(host.onFileSaved).toHaveBeenCalledWith('song.sl', newer);
        await vi.waitFor(() =>
            expect(guest.onFileSaved).toHaveBeenCalledWith('song.sl', newer),
        );
    });

    it('a control moved in what still plays stays once it is opened again', async () => {
        const { guest, host } = await session();
        await edit(guest, host);
        await host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await host.manager.closeSharedEditor('song.sl', true);
        await host.manager.commitControlIntent({
            action: { type: 'gain', value: 2 },
            bufferPath: 'song.sl',
            kind: 'mixer',
            trackKey: 'bass',
        });
        const { content } = await host.manager.openFile('song.sl');
        expect(content).toContain('gain: 2');
        expect(content).not.toContain('// ');
    });

    it('a guest’s last keystroke is there when it is opened again', async () => {
        const { guest, host } = await session();
        await guest.manager.openSharedEditor('song.sl');
        await guest.manager.openFile('song.sl');
        await host.manager.closeSharedEditor('song.sl', false);
        typeAtStart(guest.manager, 'song.sl', '// ');
        await vi.waitFor(() =>
            expect(host.manager.getDocContent('song.sl')).toBe(`// ${SONG}`),
        );
        expect(await host.manager.openFile('song.sl')).toMatchObject({
            content: `// ${SONG}`,
            savedContent: SONG,
        });
    });

    it('an untitled one never comes back', async () => {
        const { guest, host } = await session();
        const { path: untitled } =
            await host.manager.createUntitledBuffer(SONG);
        await host.manager.closeSharedEditor(untitled, true);
        await expect(guest.manager.openSharedEditor(untitled)).rejects.toThrow(
            'No longer open',
        );
        expect(openIn(host)).toEqual([]);
    });

    it('reopening it shows what another program wrote meanwhile', async () => {
        const { guest, host } = await session();
        await host.manager.openSharedEditor('song.sl');
        await host.manager.closeSharedEditor('song.sl', false);
        const newer = SONG.replace('c2', 'g2');
        await fsp.writeFile(song(), newer);
        expect(await guest.manager.openFile('song.sl')).toMatchObject({
            content: newer,
            savedContent: newer,
        });
    });

    it('an open file keeps its edits whatever is on the disk', async () => {
        const { guest, host } = await session();
        await edit(guest, host);
        await fsp.writeFile(song(), 'other\n');
        await host.manager.openSharedEditor('song.sl');
        expect(host.manager.getDocContent('song.sl')).toBe(`// ${SONG}`);
    });
});
