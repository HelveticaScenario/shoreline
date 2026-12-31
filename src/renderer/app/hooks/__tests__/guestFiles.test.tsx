// @vitest-environment jsdom

/**
 * A guest edits the host's files but never saves or closes them: Save says so,
 * and a close asks the host. Files on the guest's own computer keep every
 * command.
 */

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';
import type { EditorBuffer } from '../../../types/editor';

const api = vi.hoisted(() => ({
    history: { untitledClosed: vi.fn() },
    onContextMenuCommand: vi.fn(() => () => {}),
    session: {
        closeSharedEditor: vi.fn(async () => true),
        createUntitled: vi.fn(),
        requestEditorClose: vi.fn(),
    },
    showUnsavedChangesDialog: vi.fn(),
}));
vi.mock('../../../electronAPI', () => ({ default: api }));

import {
    isManagedByHost,
    setSessionSnapshot,
} from '../../../session/sessionBridge';
import { useBufferTabs } from '../useBufferTabs';
import { useFileActions } from '../useFileActions';

const DEFAULT = "keys: $sine('a3')\n";
const SONG = '/cache/ws/song.sl';
const KEYBINDINGS = '/home/keybindings.json';

const file = (filePath: string, dirty: boolean): EditorBuffer => ({
    content: 'edited',
    dirty,
    filePath,
    id: filePath,
    kind: 'file',
    savedContent: dirty ? 'saved' : 'edited',
});
const untitled = (content: string, dirty = false): EditorBuffer => ({
    content,
    dirty,
    id: 'untitled-1',
    kind: 'untitled',
});

function setRole(
    role: 'guest' | 'host' | null,
    { roomCode = 'tide-1', selfId = 'me' } = {},
) {
    setSessionSnapshot({
        clockOffsetMs: 0,
        fileTree: [],
        hostName: null,
        peers: [],
        role,
        roomCode: role && roomCode,
        selfId: role && selfId,
        selfName: '',
        status: role ? 'connected' : 'disconnected',
        workspaceRoot: '/cache/ws',
    });
}

const saveFile = vi.fn(async (id?: string) => id);
const dispatch = vi.fn();
const discardUnsavedFiles = vi.fn();
const chooseWorkspace = vi.fn(async () => true);
const showNotice = vi.fn();
const showError = vi.fn();

function render(buffers: EditorBuffer[], activeBufferId?: string) {
    let hooks!: {
        actions: ReturnType<typeof useFileActions>;
        tabs: ReturnType<typeof useBufferTabs>;
    };
    function Probe() {
        const tabs = useBufferTabs({
            activeBufferId,
            buffers,
            defaultPatch: DEFAULT,
            dispatch,
            saveFile,
            showError,
            showNotice,
            workspaceRoot: '/cache/ws',
        });
        const actions = useFileActions({
            chooseWorkspace,
            ensureKeybindingsFile: async () => KEYBINDINGS,
            files: {
                activeBufferId,
                buffers,
                discardUnsavedFiles,
                saveFile,
            } as unknown as Parameters<typeof useFileActions>[0]['files'],
            onPathRenamed: () => {},
            showError,
            showNotice,
        });
        hooks = { actions, tabs };
        return null;
    }
    mount(createElement(Probe));
    return hooks;
}

async function close(buffer: EditorBuffer) {
    const id = buffer.kind === 'file' ? buffer.filePath : buffer.id;
    const { tabs } = render([buffer], id);
    await act(() => tabs.closeBuffer(id));
    return dispatch.mock.calls.some(([action]) => action.type === 'close');
}

beforeEach(() => setRole('guest'));
afterEach(() => {
    setRole(null);
    vi.clearAllMocks();
});

test('the host manages what a guest shares with it, and nothing else', () => {
    for (const id of [SONG, 'song.sl', 'untitled-1']) {
        expect(isManagedByHost(id)).toBe(true);
    }
    expect(isManagedByHost(KEYBINDINGS)).toBe(false);
    expect(isManagedByHost(undefined)).toBe(false);
    setRole('host');
    expect(isManagedByHost(SONG)).toBe(false);
    setRole(null);
    expect(isManagedByHost(SONG)).toBe(false);
});

describe('saving as a guest', () => {
    test.each([
        ['the active file', SONG, undefined],
        ['an untitled buffer from its menu', KEYBINDINGS, 'untitled-1'],
    ])('%s shows a notice and saves nothing', async (_what, active, id) => {
        const { actions } = render([], active);
        await actions.save(id);
        expect(showNotice).toHaveBeenCalledWith(
            'Only the host can save files in this session',
        );
        expect(showError).not.toHaveBeenCalled();
        expect(saveFile).not.toHaveBeenCalled();
    });

    test('a file of the guest’s own is saved', async () => {
        await render([], KEYBINDINGS).actions.save();
        expect(saveFile).toHaveBeenCalled();
        expect(showNotice).not.toHaveBeenCalled();
    });

    test('the host saves', async () => {
        setRole('host');
        await render([], SONG).actions.save();
        expect(saveFile).toHaveBeenCalled();
    });
});

/** Ways the session a request was made in is over when its answer comes. */
const SESSION_CHANGES = [
    ['the session ends', () => setRole(null)],
    [
        'the host starts the room again',
        () => setRole('guest', { selfId: 'me-again' }),
    ],
    [
        'the guest joins another room',
        () => setRole('guest', { roomCode: 'tide-2' }),
    ],
    [
        'the guest hosts a session',
        () => setRole('host', { selfId: 'me-again' }),
    ],
] as const;

describe('closing as a guest', () => {
    test('leaves the tab open while the host decides', async () => {
        api.session.requestEditorClose.mockResolvedValue(true);
        expect(await close(file(SONG, true))).toBe(false);
        expect(api.session.requestEditorClose).toHaveBeenCalledWith('song.sl');
        expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
        expect(api.showUnsavedChangesDialog).not.toHaveBeenCalled();
        expect(showNotice).toHaveBeenCalledWith(
            'Asked the host to close song.sl',
        );
    });

    test('closes the tab once the host has', async () => {
        api.session.requestEditorClose.mockResolvedValue(false);
        expect(await close(untitled(DEFAULT))).toBe(true);
        expect(api.session.requestEditorClose).toHaveBeenCalledWith(
            'untitled:1',
        );
        expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
        expect(showNotice).not.toHaveBeenCalled();
    });

    test('says so when the host cannot be asked', async () => {
        api.session.requestEditorClose.mockRejectedValue(new Error('gone'));
        expect(await close(file(SONG, false))).toBe(false);
        expect(showError).toHaveBeenCalledWith('Failed to close song.sl: gone');
    });

    test.each(SESSION_CHANGES)(
        'an answer closes nothing once %s',
        async (_what, change) => {
            api.session.requestEditorClose.mockImplementation(async () => {
                change();
                return false;
            });
            expect(await close(untitled('bass', true))).toBe(false);
            expect(showError).not.toHaveBeenCalled();
            expect(showNotice).not.toHaveBeenCalled();
        },
    );

    test('a file of the guest’s own offers to save', async () => {
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        expect(await close(file(KEYBINDINGS, true))).toBe(true);
        expect(saveFile).toHaveBeenCalledWith(KEYBINDINGS);
        expect(api.session.requestEditorClose).not.toHaveBeenCalled();
    });
});

describe('closing with unsaved edits', () => {
    test('the host’s Don’t Save drops the edits for everyone', async () => {
        setRole('host');
        api.showUnsavedChangesDialog.mockResolvedValue(1);
        expect(await close(file(SONG, true))).toBe(true);
        expect(api.session.closeSharedEditor).toHaveBeenCalledWith(
            'song.sl',
            true,
        );
    });

    test('the host’s Save keeps them', async () => {
        setRole('host');
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        expect(await close(file(SONG, true))).toBe(true);
        expect(api.session.closeSharedEditor).toHaveBeenCalledWith(
            'song.sl',
            false,
        );
    });

    test('Cancel keeps the tab and the edits', async () => {
        setRole('host');
        api.showUnsavedChangesDialog.mockResolvedValue(2);
        expect(await close(file(SONG, true))).toBe(false);
        expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
        expect(saveFile).not.toHaveBeenCalled();
    });

    test.each(SESSION_CHANGES)(
        'the host’s Save closes nothing once %s',
        async (_what, change) => {
            setRole('host');
            api.showUnsavedChangesDialog.mockResolvedValue(0);
            saveFile.mockImplementationOnce(async (id) => {
                change();
                return id;
            });
            expect(await close(file(SONG, true))).toBe(false);
            expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
        },
    );

    test('edits typed while the host saved keep it open', async () => {
        setRole('host');
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        api.session.closeSharedEditor.mockResolvedValueOnce(false);
        expect(await close(file(SONG, true))).toBe(false);
        expect(showNotice).toHaveBeenCalledWith(
            'Kept song.sl open: it has new edits',
        );
    });

    test('a close that fails keeps it open', async () => {
        setRole('host');
        api.session.closeSharedEditor.mockRejectedValueOnce(new Error('gone'));
        expect(await close(file(SONG, false))).toBe(false);
        expect(showError).toHaveBeenCalledWith('Failed to close song.sl: gone');
    });

    test.each(SESSION_CHANGES)(
        'a close that fails says nothing once %s',
        async (_what, change) => {
            setRole('host');
            api.session.closeSharedEditor.mockImplementationOnce(async () => {
                change();
                throw new Error('gone');
            });
            expect(await close(file(SONG, false))).toBe(false);
            expect(showError).not.toHaveBeenCalled();
        },
    );

    test('a save that fails keeps it open', async () => {
        setRole('host');
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        saveFile.mockRejectedValueOnce(new Error('disk full'));
        expect(await close(file(SONG, true))).toBe(false);
        expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
        expect(showError).toHaveBeenCalledWith('disk full');
    });

    test('an answer given after joining a session closes nothing', async () => {
        setRole(null);
        api.showUnsavedChangesDialog.mockImplementation(async () => {
            setRole('guest');
            return 1;
        });
        expect(await close(untitled('bass', true))).toBe(false);
        expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
    });
});

describe('a new untitled buffer in a session', () => {
    const openNew = async () => {
        const { tabs } = render([]);
        await act(async () => tabs.createUntitledFile());
        return dispatch.mock.calls.map(([action]) => action);
    };

    test('is the one the host opened', async () => {
        api.session.createUntitled.mockResolvedValue({ path: 'untitled:4' });
        expect(await openNew()).toEqual([
            {
                activate: true,
                content: DEFAULT,
                id: 'untitled-4',
                savedContent: DEFAULT,
                type: 'openRemoteUntitled',
            },
        ]);
    });

    test('opens nowhere when the host cannot open it', async () => {
        api.session.createUntitled.mockRejectedValue(new Error('timed out'));
        expect(await openNew()).toEqual([]);
        expect(showError).toHaveBeenCalledWith('timed out');
    });

    test('is the user’s own once the session is over', async () => {
        api.session.createUntitled.mockImplementation(async () => {
            setRole(null);
            throw new Error('session ended');
        });
        expect(await openNew()).toEqual([
            { content: DEFAULT, type: 'createUntitled' },
        ]);
        expect(showError).not.toHaveBeenCalled();
    });
});

describe('opening another workspace', () => {
    test.each([true, false])(
        'files keep their edits until a folder is chosen: %s',
        async (isChosen) => {
            setRole('host');
            api.showUnsavedChangesDialog.mockResolvedValue(1);
            chooseWorkspace.mockImplementationOnce(async () => {
                expect(discardUnsavedFiles).not.toHaveBeenCalled();
                return isChosen;
            });
            const { actions } = render([file(SONG, true)], SONG);
            await act(() => actions.switchWorkspace());
            expect(chooseWorkspace).toHaveBeenCalled();
            expect(discardUnsavedFiles.mock.calls).toEqual(
                isChosen ? [[[SONG]]] : [],
            );
        },
    );
});

describe('leaving the workspace as a guest', () => {
    test('asks nothing about the host’s files', async () => {
        const { actions } = render([file(SONG, true)], SONG);
        expect(await actions.settleDirtyFiles()).toBe(true);
        expect(api.showUnsavedChangesDialog).not.toHaveBeenCalled();
        expect(discardUnsavedFiles).not.toHaveBeenCalled();
    });

    test('settles only the guest’s own files', async () => {
        api.showUnsavedChangesDialog.mockResolvedValue(1);
        const { actions } = render(
            [file(SONG, true), file(KEYBINDINGS, true)],
            SONG,
        );
        expect(await actions.settleDirtyFiles()).toBe(true);
        expect(api.showUnsavedChangesDialog).toHaveBeenCalledWith(KEYBINDINGS);
        expect(discardUnsavedFiles).toHaveBeenCalledWith([KEYBINDINGS]);
    });
});
