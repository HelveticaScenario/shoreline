// @vitest-environment jsdom

/**
 * Invariants around buffer identity and dirty tracking in useEditorBuffers:
 *
 * - File buffers are identified by absolute path everywhere, including a
 *   just-saved untitled buffer (the save dialog returns workspace-relative
 *   paths for in-workspace saves), so one disk file can never be open as two
 *   divergent buffers. Opening a file again while its first read is in
 *   flight shares that read.
 * - Saving only marks a buffer clean if its content still equals the snapshot
 *   that reached disk; keystrokes landing during the async write stay dirty
 *   and are never reverted.
 * - A file buffer is dirty exactly when its content differs from what is on
 *   disk, including buffers restored from storage.
 * - Saving never overwrites a file that changed on disk since the buffer last
 *   read or wrote it: the save is refused as a conflict, resolved by
 *   overwriting or by reverting the buffer to the disk content.
 * - Open file buffers are watched; a clean buffer takes external changes to
 *   its file, a dirty one keeps its edits.
 * - Closing a dirty untitled buffer via the Save choice closes the tab under
 *   the buffer's post-save id; cancelling the save dialog keeps the tab open.
 * - Deleting the file shown in the editor shows the tab closing it would.
 * - Moving or renaming a file or folder carries the open buffers of every
 *   file inside it, and a closed file keeps its view state.
 */

import { act, createElement, useEffect } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const api = vi.hoisted(() => ({
    filesystem: {
        deleteFile: vi.fn(),
        moveFile: vi.fn(),
        readFile: vi.fn(),
        renameFile: vi.fn(),
        onFileChanged: vi.fn(),
        showSaveDialog: vi.fn(),
        watchOpenFiles: vi.fn(),
        writeFile: vi.fn(),
    },
    history: { buffersReopened: vi.fn(), untitledClosed: vi.fn() },
    showUnsavedChangesDialog: vi.fn(),
}));

vi.mock('../../../electronAPI', () => ({ default: api }));

import { useEditorBuffers } from '../useEditorBuffers';

type Hook = ReturnType<typeof useEditorBuffers>;

const WORKSPACE = '/workspace';

function renderBuffersHook(refreshFileTree = async () => {}) {
    const hookRef = { current: null as unknown as Hook };
    function Probe() {
        const hook = useEditorBuffers({
            quotes: 'single',
            refreshFileTree,
            showError: () => {},
            showNotice: () => {},
            workspaceRoot: WORKSPACE,
        });
        // act() flushes effects, so hookRef is fresh after every act block.
        useEffect(() => {
            hookRef.current = hook;
        });
        return null;
    }
    mount(createElement(Probe));
    return hookRef;
}

/** Let pending IPC promises settle. */
async function flush(ms = 0) {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    api.filesystem.watchOpenFiles.mockResolvedValue(undefined);
    api.filesystem.onFileChanged.mockReturnValue(() => {});
});

/** Deliver a change event as the main process's file watcher would. */
function emitFileChange(filePath: string, content: string) {
    const listener = api.filesystem.onFileChanged.mock.lastCall?.[0] as
        ((change: { filePath: string; content: string }) => void) | undefined;
    act(() => listener?.({ content, filePath }));
}

describe('buffer identity is the absolute file path', () => {
    test('saving an untitled buffer resolves the dialog result against the workspace root', async () => {
        api.filesystem.showSaveDialog.mockResolvedValue('newfile.mjs');
        api.filesystem.writeFile.mockResolvedValue({ success: true });

        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());

        await act(async () => {
            await hookRef.current.saveFile();
        });

        expect(api.filesystem.showSaveDialog).toHaveBeenCalledWith(
            'untitled.sl',
        );
        const buffer = hookRef.current.buffers[0];
        expect(buffer.kind).toBe('file');
        expect(buffer.kind === 'file' ? buffer.filePath : undefined).toBe(
            `${WORKSPACE}/newfile.mjs`,
        );
        expect(hookRef.current.activeBufferId).toBe(`${WORKSPACE}/newfile.mjs`);
        expect(api.filesystem.writeFile).toHaveBeenCalledWith(
            `${WORKSPACE}/newfile.mjs`,
            expect.any(String),
            undefined,
            expect.stringMatching(/^untitled-/),
        );
    });

    test('opening a just-saved untitled buffer from the file tree reuses the buffer', async () => {
        api.filesystem.showSaveDialog.mockResolvedValue('newfile.mjs');
        api.filesystem.writeFile.mockResolvedValue({ success: true });

        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        await act(async () => {
            await hookRef.current.saveFile();
        });

        // The file tree hands openFile a workspace-relative path.
        api.filesystem.readFile.mockResolvedValue('disk content');
        await act(async () => {
            await hookRef.current.openFile('newfile.mjs');
        });

        expect(hookRef.current.buffers).toHaveLength(1);
        expect(hookRef.current.activeBufferId).toBe(`${WORKSPACE}/newfile.mjs`);
        expect(api.filesystem.readFile).not.toHaveBeenCalled();
    });
});

describe('a file is open in one buffer', () => {
    test('opening a file again before its read finishes shares the read', async () => {
        let resolveRead: (content: string) => void = () => {};
        api.filesystem.readFile.mockImplementation(
            () =>
                new Promise<string>((resolve) => {
                    resolveRead = resolve;
                }),
        );

        const hookRef = renderBuffersHook();
        let opens: Promise<void>[] = [];
        act(() => {
            opens = [
                hookRef.current.openFile('a.mjs', { preview: true }),
                hookRef.current.openFile('a.mjs', { preview: false }),
            ];
        });
        await act(async () => {
            resolveRead('content');
            await Promise.all(opens);
        });

        expect(api.filesystem.readFile).toHaveBeenCalledTimes(1);
        expect(hookRef.current.buffers).toHaveLength(1);
        expect(hookRef.current.buffers[0].isPreview).toBe(false);
        expect(hookRef.current.activeBufferId).toBe(`${WORKSPACE}/a.mjs`);
    });
});

describe('deleting the file shown in the editor', () => {
    test('shows the next tab, with another update pending', async () => {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        api.filesystem.deleteFile.mockResolvedValue({ success: true });
        api.filesystem.readFile.mockResolvedValue('content');

        const hookRef = renderBuffersHook();
        for (const name of ['a.mjs', 'b.mjs', 'c.mjs']) {
            await act(async () => {
                await hookRef.current.openFile(name);
            });
        }
        act(() => hookRef.current.setActiveBufferId(`${WORKSPACE}/b.mjs`));

        await act(async () => {
            const deleted = hookRef.current.deleteFile();
            hookRef.current.keepBuffer(`${WORKSPACE}/a.mjs`);
            await deleted;
        });

        expect(
            hookRef.current.buffers.map((b) => b.kind === 'file' && b.filePath),
        ).toEqual([`${WORKSPACE}/a.mjs`, `${WORKSPACE}/c.mjs`]);
        expect(hookRef.current.activeBufferId).toBe(`${WORKSPACE}/c.mjs`);
    });
});

describe('moving and renaming carry buffers along', () => {
    const filePaths = (hook: Hook) =>
        hook.buffers.map((b) => (b.kind === 'file' ? b.filePath : b.id));

    test('moving a folder carries the buffers of the files inside it', async () => {
        api.filesystem.readFile.mockResolvedValue('content');
        api.filesystem.moveFile.mockResolvedValue({ success: true });
        const hookRef = renderBuffersHook();
        for (const name of ['songs/intro.js', 'songs/a/b.js', 'songs.js']) {
            await act(async () => {
                await hookRef.current.openFile(name, { preview: false });
            });
        }

        await act(async () => {
            await hookRef.current.moveEntry('songs', 'lib/songs');
        });

        expect(api.filesystem.moveFile).toHaveBeenCalledWith(
            `${WORKSPACE}/songs`,
            `${WORKSPACE}/lib/songs`,
        );
        expect(filePaths(hookRef.current)).toEqual([
            `${WORKSPACE}/lib/songs/intro.js`,
            `${WORKSPACE}/lib/songs/a/b.js`,
            `${WORKSPACE}/songs.js`,
        ]);
    });

    test('a refused move leaves the buffers where they were', async () => {
        api.filesystem.readFile.mockResolvedValue('content');
        api.filesystem.moveFile.mockResolvedValue({
            error: 'A file with that name already exists.',
            success: false,
        });
        const hookRef = renderBuffersHook();
        await act(async () => {
            await hookRef.current.openFile('a.js', { preview: false });
        });

        await act(async () => {
            await expect(
                hookRef.current.moveEntry('a.js', 'lib/a.js'),
            ).rejects.toThrow('already exists');
        });

        expect(filePaths(hookRef.current)).toEqual([`${WORKSPACE}/a.js`]);
    });

    test('renaming a closed file keeps its view state', async () => {
        api.filesystem.readFile.mockResolvedValue('content');
        api.filesystem.renameFile.mockResolvedValue({ success: true });
        const hookRef = renderBuffersHook();
        const state = { scrollTop: 40 };
        const editor = {
            restoreViewState: vi.fn(),
            saveViewState: vi.fn(() => state),
        } as unknown as Parameters<Hook['viewStates']['beforeShow']>[0];
        const { viewStates } = hookRef.current;
        viewStates.beforeShow(editor, `${WORKSPACE}/a.js`);
        viewStates.beforeShow(editor, `${WORKSPACE}/b.js`);

        await act(async () => {
            await hookRef.current.handleRenameCommit(
                `${WORKSPACE}/a.js`,
                'c.js',
            );
        });
        viewStates.beforeShow(editor, `${WORKSPACE}/c.js`);
        viewStates.afterShow();

        expect(editor!.restoreViewState).toHaveBeenCalledWith(state);
    });

    test('a renamed entry is told until the file tree has it, or the rename fails', async () => {
        let listed = () => {};
        const hookRef = renderBuffersHook(
            () => new Promise<void>((resolve) => (listed = resolve)),
        );
        const entry = {
            newPath: `${WORKSPACE}/b.js`,
            path: `${WORKSPACE}/a.js`,
        };
        const commit = () =>
            hookRef.current.handleRenameCommit(entry.path, 'b.js');

        api.filesystem.renameFile.mockResolvedValue({ success: true });
        let done = Promise.resolve();
        act(() => void (done = commit()));
        expect(hookRef.current.renamed).toEqual(entry);
        await flush();
        expect(hookRef.current.renamed).toEqual(entry);
        listed();
        await act(() => done);
        expect(hookRef.current.renamed).toBeNull();

        api.filesystem.renameFile.mockResolvedValue({
            error: 'already exists',
            success: false,
        });
        await act(() => expect(commit()).rejects.toThrow('already exists'));
        expect(hookRef.current.renamed).toBeNull();
    });
});

describe('dirty tracking across an in-flight save', () => {
    test('keystrokes typed during the write stay dirty and keep their content', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('saved snapshot'));

        let resolveWrite: (v: { success: boolean }) => void = () => {};
        api.filesystem.writeFile.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveWrite = resolve;
                }),
        );

        let savePromise: Promise<string | undefined> | undefined;
        act(() => {
            savePromise = hookRef.current.saveFile();
        });
        act(() => hookRef.current.handlePatchChange('newer keystrokes'));
        await act(async () => {
            resolveWrite({ success: true });
            await savePromise;
        });

        expect(api.filesystem.writeFile).toHaveBeenCalledWith(
            `${WORKSPACE}/a.mjs`,
            'saved snapshot',
            'original',
        );
        const buffer = hookRef.current.buffers[0];
        expect(buffer.content).toBe('newer keystrokes');
        expect(buffer.dirty).toBe(true);
    });

    test('a save with no concurrent edits marks the buffer clean', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('edited'));
        api.filesystem.writeFile.mockResolvedValue({ success: true });

        await act(async () => {
            await hookRef.current.saveFile();
        });

        const buffer = hookRef.current.buffers[0];
        expect(buffer.content).toBe('edited');
        expect(buffer.dirty).toBe(false);
    });

    test('saving an untitled buffer preserves keystrokes typed while the dialog and write were pending', async () => {
        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        act(() => hookRef.current.handlePatchChange('saved snapshot'));

        api.filesystem.showSaveDialog.mockResolvedValue('u.mjs');
        let resolveWrite: (v: { success: boolean }) => void = () => {};
        api.filesystem.writeFile.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveWrite = resolve;
                }),
        );

        let savePromise: Promise<string | undefined> | undefined;
        act(() => {
            savePromise = hookRef.current.saveFile();
        });
        await flush(0);
        act(() => hookRef.current.handlePatchChange('newer keystrokes'));
        await act(async () => {
            resolveWrite({ success: true });
            await savePromise;
        });

        expect(api.filesystem.writeFile).toHaveBeenCalledWith(
            `${WORKSPACE}/u.mjs`,
            'saved snapshot',
            undefined,
            expect.stringMatching(/^untitled-/),
        );
        const buffer = hookRef.current.buffers[0];
        expect(buffer.kind).toBe('file');
        expect(buffer.content).toBe('newer keystrokes');
        expect(buffer.dirty).toBe(true);
    });
});

describe('file buffers are dirty only when they differ from disk', () => {
    test('editing back to the disk content clears the dirty flag', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });

        act(() => hookRef.current.handlePatchChange('original!'));
        expect(hookRef.current.buffers[0].dirty).toBe(true);

        act(() => hookRef.current.handlePatchChange('original'));
        expect(hookRef.current.buffers[0].dirty).toBe(false);
    });

    test('editing back to the content of the last save clears the dirty flag', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        api.filesystem.writeFile.mockResolvedValue({ success: true });
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('saved'));
        await act(async () => {
            await hookRef.current.saveFile();
        });

        act(() => hookRef.current.handlePatchChange('original'));
        expect(hookRef.current.buffers[0].dirty).toBe(true);
        act(() => hookRef.current.handlePatchChange('saved'));
        expect(hookRef.current.buffers[0].dirty).toBe(false);
    });

    test('a restored buffer is compared against the file on disk', async () => {
        window.localStorage.setItem(
            'modular_unsaved_buffers',
            JSON.stringify([
                {
                    content: 'same',
                    filePath: `${WORKSPACE}/same.mjs`,
                    id: `${WORKSPACE}/same.mjs`,
                    kind: 'file',
                },
                {
                    content: 'edited',
                    filePath: `${WORKSPACE}/edited.mjs`,
                    id: `${WORKSPACE}/edited.mjs`,
                    kind: 'file',
                },
            ]),
        );
        api.filesystem.readFile.mockImplementation(async (path: string) =>
            path.endsWith('same.mjs') ? 'same' : 'on disk',
        );

        const hookRef = renderBuffersHook();
        await flush(0);

        const dirtyByPath = Object.fromEntries(
            hookRef.current.buffers.map((b) => [
                b.kind === 'file' ? b.filePath : b.id,
                b.dirty,
            ]),
        );
        expect(dirtyByPath).toEqual({
            [`${WORKSPACE}/edited.mjs`]: true,
            [`${WORKSPACE}/same.mjs`]: false,
        });
    });
});

describe('restored buffers keep their baseline', () => {
    test('the baseline is persisted with an unsaved file buffer', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('mine'));

        const [snapshot] = JSON.parse(
            window.localStorage.getItem('modular_unsaved_buffers')!,
        );
        expect(snapshot).toMatchObject({
            content: 'mine',
            savedContent: 'original',
        });
    });

    test('edits restored over a file changed while closed still conflict', async () => {
        window.localStorage.setItem(
            'modular_unsaved_buffers',
            JSON.stringify([
                {
                    content: 'mine',
                    filePath: `${WORKSPACE}/a.mjs`,
                    id: `${WORKSPACE}/a.mjs`,
                    kind: 'file',
                    savedContent: 'original',
                },
            ]),
        );
        api.filesystem.readFile.mockResolvedValue('changed while closed');

        const hookRef = renderBuffersHook();
        await flush(0);

        const buffer = hookRef.current.buffers[0];
        expect(buffer.content).toBe('mine');
        expect(buffer.dirty).toBe(true);
        api.filesystem.writeFile.mockResolvedValue({ success: true });
        await act(async () => {
            await hookRef.current.saveFile();
        });
        expect(api.filesystem.writeFile).toHaveBeenLastCalledWith(
            `${WORKSPACE}/a.mjs`,
            'mine',
            'original',
        );
    });

    test('a restored buffer matching its file is clean', async () => {
        window.localStorage.setItem(
            'modular_unsaved_buffers',
            JSON.stringify([
                {
                    content: 'mine',
                    filePath: `${WORKSPACE}/a.mjs`,
                    id: `${WORKSPACE}/a.mjs`,
                    kind: 'file',
                    savedContent: 'original',
                },
            ]),
        );
        api.filesystem.readFile.mockResolvedValue('mine');

        const hookRef = renderBuffersHook();
        await flush(0);

        expect(hookRef.current.buffers[0].dirty).toBe(false);
    });
});

describe('save conflicts with changes on disk', () => {
    async function openEdited(hookRef: { current: Hook }) {
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('mine'));
    }

    test('a save sends the content last read from disk as the expected base', async () => {
        const hookRef = renderBuffersHook();
        await openEdited(hookRef);
        api.filesystem.writeFile.mockResolvedValue({ success: true });

        await act(async () => {
            await hookRef.current.saveFile();
        });

        expect(api.filesystem.writeFile).toHaveBeenCalledWith(
            `${WORKSPACE}/a.mjs`,
            'mine',
            'original',
        );
        expect(hookRef.current.saveConflict).toBeNull();
    });

    test('a refused save keeps the buffer dirty and reports the conflict', async () => {
        const hookRef = renderBuffersHook();
        await openEdited(hookRef);
        api.filesystem.writeFile.mockResolvedValue({
            conflict: true,
            success: false,
        });

        let saved: string | undefined = 'unset';
        await act(async () => {
            saved = await hookRef.current.saveFile();
        });

        expect(saved).toBeUndefined();
        expect(hookRef.current.buffers[0].dirty).toBe(true);
        expect(hookRef.current.saveConflict).toEqual({
            bufferId: `${WORKSPACE}/a.mjs`,
            filePath: `${WORKSPACE}/a.mjs`,
        });
    });

    test('overwriting writes without an expected base and marks the buffer clean', async () => {
        const hookRef = renderBuffersHook();
        await openEdited(hookRef);
        api.filesystem.writeFile.mockResolvedValueOnce({
            conflict: true,
            success: false,
        });
        await act(async () => {
            await hookRef.current.saveFile();
        });

        api.filesystem.writeFile.mockResolvedValue({ success: true });
        await act(async () => {
            await hookRef.current.overwriteOnConflict(`${WORKSPACE}/a.mjs`);
        });

        expect(api.filesystem.writeFile).toHaveBeenLastCalledWith(
            `${WORKSPACE}/a.mjs`,
            'mine',
            undefined,
        );
        expect(hookRef.current.buffers[0].dirty).toBe(false);
        expect(hookRef.current.saveConflict).toBeNull();
    });

    test('reverting replaces the buffer with the disk content and uses it as the new base', async () => {
        const hookRef = renderBuffersHook();
        await openEdited(hookRef);

        act(() =>
            hookRef.current.revertToDiskContent(`${WORKSPACE}/a.mjs`, 'theirs'),
        );
        expect(hookRef.current.buffers[0].content).toBe('theirs');
        expect(hookRef.current.buffers[0].dirty).toBe(false);

        act(() => hookRef.current.handlePatchChange('mine again'));
        api.filesystem.writeFile.mockResolvedValue({ success: true });
        await act(async () => {
            await hookRef.current.saveFile();
        });
        expect(api.filesystem.writeFile).toHaveBeenLastCalledWith(
            `${WORKSPACE}/a.mjs`,
            'mine again',
            'theirs',
        );
    });
});

describe('external changes to open files', () => {
    test('the watched set follows the open file buffers', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('content');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        expect(api.filesystem.watchOpenFiles).toHaveBeenLastCalledWith([
            `${WORKSPACE}/a.mjs`,
        ]);

        await act(async () => {
            await hookRef.current.closeBuffer(`${WORKSPACE}/a.mjs`);
        });
        await flush();
        expect(api.filesystem.watchOpenFiles).toHaveBeenLastCalledWith([]);
    });

    test('a clean buffer reloads the new content', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });

        emitFileChange(`${WORKSPACE}/a.mjs`, 'theirs');

        const buffer = hookRef.current.buffers[0];
        expect(buffer.content).toBe('theirs');
        expect(buffer.dirty).toBe(false);
        expect(buffer.kind === 'file' && buffer.savedContent).toBe('theirs');
    });

    test('a dirty buffer keeps its edits and its next save conflicts', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('mine'));

        emitFileChange(`${WORKSPACE}/a.mjs`, 'theirs');

        const buffer = hookRef.current.buffers[0];
        expect(buffer.content).toBe('mine');
        expect(buffer.dirty).toBe(true);
        api.filesystem.writeFile.mockResolvedValue({ success: true });
        await act(async () => {
            await hookRef.current.saveFile();
        });
        expect(api.filesystem.writeFile).toHaveBeenLastCalledWith(
            `${WORKSPACE}/a.mjs`,
            'mine',
            'original',
        );
    });

    test('a change matching the dirty buffer marks it clean', async () => {
        const hookRef = renderBuffersHook();
        api.filesystem.readFile.mockResolvedValue('original');
        await act(async () => {
            await hookRef.current.openFile('a.mjs');
        });
        act(() => hookRef.current.handlePatchChange('same'));

        emitFileChange(`${WORKSPACE}/a.mjs`, 'same');

        expect(hookRef.current.buffers[0].dirty).toBe(false);
    });
});

describe('the buffers that come back unsaved', () => {
    test('are named once, with their text, so their histories go on from it', () => {
        window.localStorage.setItem(
            'modular_unsaved_buffers',
            JSON.stringify([
                {
                    content: 'mine',
                    filePath: `${WORKSPACE}/a.sl`,
                    id: `${WORKSPACE}/a.sl`,
                    kind: 'file',
                    savedContent: 'disk',
                },
                { content: 'new', id: 'untitled-2', kind: 'untitled' },
            ]),
        );
        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        expect(api.history.buffersReopened.mock.calls).toEqual([
            [
                [
                    { patch: `${WORKSPACE}/a.sl`, text: 'mine' },
                    { patch: 'untitled-2', text: 'new' },
                ],
            ],
        ]);
    });
});

describe('the history of an untitled buffer', () => {
    test('goes when the buffer closes, here or on another player’s computer', async () => {
        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        await act(() => hookRef.current.closeBuffer('untitled-1'));
        expect(api.history.untitledClosed.mock.calls).toEqual([['untitled-1']]);
        act(() => hookRef.current.createUntitledFile());
        act(() => hookRef.current.closeRemoteBuffer('untitled-1'));
        expect(api.history.untitledClosed).toHaveBeenCalledTimes(2);
    });

    test('stays while a session sets the buffer aside', () => {
        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        act(() => hookRef.current.enterGuestSession());
        act(() => hookRef.current.leaveGuestSession());
        expect(hookRef.current.buffers).toHaveLength(1);
        expect(api.history.untitledClosed).not.toHaveBeenCalled();
    });
});

describe('closing a dirty untitled buffer with Save', () => {
    test('closes the tab under the buffer id assigned by the save', async () => {
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        api.filesystem.showSaveDialog.mockResolvedValue('kept.mjs');
        api.filesystem.writeFile.mockResolvedValue({ success: true });

        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        act(() => hookRef.current.handlePatchChange('some content'));

        await act(async () => {
            await hookRef.current.closeBuffer('untitled-1');
        });
        await flush();

        expect(api.filesystem.writeFile).toHaveBeenCalledWith(
            `${WORKSPACE}/kept.mjs`,
            'some content',
            undefined,
            'untitled-1',
        );
        expect(hookRef.current.buffers).toHaveLength(0);
        expect(hookRef.current.activeBufferId).toBeUndefined();
    });

    test('keeps the tab open when the save dialog is cancelled', async () => {
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        api.filesystem.showSaveDialog.mockResolvedValue(null);

        const hookRef = renderBuffersHook();
        act(() => hookRef.current.createUntitledFile());
        act(() => hookRef.current.handlePatchChange('some content'));

        await act(async () => {
            await hookRef.current.closeBuffer('untitled-1');
        });
        await flush();

        expect(hookRef.current.buffers).toHaveLength(1);
        expect(hookRef.current.buffers[0].content).toBe('some content');
        expect(api.filesystem.writeFile).not.toHaveBeenCalled();
    });
});
