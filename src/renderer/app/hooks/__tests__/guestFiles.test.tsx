// @vitest-environment jsdom

/**
 * A guest edits the host's files but never saves them: Save says so, and a
 * close that gives up work asks first, without offering to save. Files on the
 * guest's own computer keep every command.
 */

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';
import type { EditorBuffer } from '../../../types/editor';

const api = vi.hoisted(() => ({
    history: { untitledClosed: vi.fn() },
    onContextMenuCommand: vi.fn(() => () => {}),
    session: { closeSharedEditor: vi.fn(async () => {}) },
    showCloseSharedDialog: vi.fn(),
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
            workspaceRoot: '/cache/ws',
        });
        const actions = useFileActions({
            chooseWorkspace: async () => {},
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

describe('closing as a guest', () => {
    test.each([
        ['an untitled buffer', untitled('bass', true), 'untitled-1'],
        // What others typed before this guest joined does not make it dirty.
        [
            'a clean untitled buffer with work in it',
            untitled('bass'),
            'untitled-1',
        ],
        ['a file with unsaved edits', file(SONG, true), 'song.sl'],
    ])(
        '%s asks first, without offering to save',
        async (_what, buffer, name) => {
            api.showCloseSharedDialog.mockResolvedValue(false);
            expect(await close(buffer)).toBe(false);
            expect(api.session.closeSharedEditor).not.toHaveBeenCalled();

            api.showCloseSharedDialog.mockResolvedValue(true);
            expect(await close(buffer)).toBe(true);
            expect(api.session.closeSharedEditor).toHaveBeenCalledTimes(1);

            expect(api.showCloseSharedDialog).toHaveBeenCalledWith(
                name,
                buffer.kind,
            );
            expect(api.showUnsavedChangesDialog).not.toHaveBeenCalled();
            expect(saveFile).not.toHaveBeenCalled();
        },
    );

    test.each([
        ['an emptied untitled buffer', untitled(' \n', true)],
        ['an untouched new buffer', untitled(DEFAULT)],
        ['a saved file', file(SONG, false)],
    ])('%s closes without asking', async (_what, buffer) => {
        expect(await close(buffer)).toBe(true);
        expect(api.showCloseSharedDialog).not.toHaveBeenCalled();
    });

    test.each([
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
    ])(
        'an answer closes nothing once %s while it is asked',
        async (_what, change) => {
            api.showCloseSharedDialog.mockImplementation(async () => {
                change();
                return true;
            });
            expect(await close(untitled('bass', true))).toBe(false);
            expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
        },
    );

    test('a file of the guest’s own offers to save', async () => {
        api.showUnsavedChangesDialog.mockResolvedValue(0);
        expect(await close(file(KEYBINDINGS, true))).toBe(true);
        expect(saveFile).toHaveBeenCalledWith(KEYBINDINGS);
        expect(api.showCloseSharedDialog).not.toHaveBeenCalled();
    });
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
