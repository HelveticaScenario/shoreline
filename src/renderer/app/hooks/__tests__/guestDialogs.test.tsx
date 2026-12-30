// @vitest-environment jsdom

import { act, createElement, useEffect } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const api = vi.hoisted(() => ({
    filesystem: {
        onFileChanged: vi.fn(() => () => {}),
        readFile: vi.fn(),
        showSaveDialog: vi.fn(),
        watchOpenFiles: vi.fn(async () => {}),
        writeFile: vi.fn(async () => ({ success: true })),
    },
    history: { buffersReopened: vi.fn(), untitledClosed: vi.fn() },
    session: { closeSharedEditor: vi.fn(async () => {}) },
    showUnsavedChangesDialog: vi.fn(),
}));

vi.mock('../../../electronAPI', () => ({ default: api }));

import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../../session/sessionBridge';
import { useEditorBuffers } from '../useEditorBuffers';

type Hook = ReturnType<typeof useEditorBuffers>;

const idle = getSessionBridgeState().snapshot;
const ID = 'untitled-1';
const [SAVE, DISCARD] = [0, 1];

/** A window with an unsaved buffer that has the id of one the host shares. */
function start() {
    const ref = { current: null as unknown as Hook };
    function Probe() {
        const hook = useEditorBuffers({
            quotes: 'single',
            refreshFileTree: async () => {},
            showError: () => {},
            workspaceRoot: '/workspace',
        });
        useEffect(() => {
            ref.current = hook;
        });
        return null;
    }
    mount(createElement(Probe));
    act(() => ref.current.createUntitledFile());
    act(() => ref.current.handlePatchChange('own'));
    return {
        join: () => {
            act(() => {
                setSessionSnapshot({
                    ...idle,
                    role: 'guest',
                    status: 'connected',
                });
                ref.current.enterGuestSession();
            });
            act(() => ref.current.openRemoteUntitled(ID, 'saved', true));
            act(() => ref.current.applyRemoteContent(ID, 'host'));
        },
        leave: () =>
            act(() => {
                setSessionSnapshot(idle);
                ref.current.leaveGuestSession();
            }),
        ref,
        texts: () => ref.current.buffers.map(({ content }) => content),
    };
}

/** Holds the answer to `dialog` until the function it returns gives it. */
function held<T>(dialog: { mockReturnValue: (answer: Promise<T>) => void }) {
    let answer!: (value: T) => void;
    dialog.mockReturnValue(
        new Promise<T>((resolve) => {
            answer = resolve;
        }),
    );
    return (value: T) => answer(value);
}

beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    act(() => setSessionSnapshot(idle));
});

describe('a dialog answered once its buffer’s id is another’s', () => {
    test.each([
        ['Don’t Save', DISCARD],
        ['Save', SAVE],
    ])(
        'leaves a guest’s own buffer as it is after the session (%s)',
        async (_case, response) => {
            const { join, leave, ref, texts } = start();
            join();
            const answer = held<number>(api.showUnsavedChangesDialog);
            api.filesystem.showSaveDialog.mockResolvedValue('b.sl');
            let closing!: Promise<void>;
            act(() => {
                closing = ref.current.closeBuffer(ID);
            });
            leave();
            await act(async () => {
                answer(response);
                await closing;
            });
            expect(texts()).toEqual(['own']);
            expect(api.history.untitledClosed).not.toHaveBeenCalled();
            expect(api.filesystem.writeFile).not.toHaveBeenCalled();
        },
    );

    test('leaves the host’s buffer open in the session', async () => {
        const { join, ref, texts } = start();
        const answer = held<number>(api.showUnsavedChangesDialog);
        let closing!: Promise<void>;
        act(() => {
            closing = ref.current.closeBuffer(ID);
        });
        join();
        await act(async () => {
            answer(DISCARD);
            await closing;
        });
        expect(texts()).toEqual(['host']);
        expect(api.session.closeSharedEditor).not.toHaveBeenCalled();
    });

    test('saves nothing', async () => {
        const { join, leave, ref, texts } = start();
        join();
        const answer = held<string>(api.filesystem.showSaveDialog);
        let saving!: Promise<unknown>;
        act(() => {
            saving = ref.current.saveFile(ID);
        });
        leave();
        await act(async () => {
            answer('b.sl');
            await saving;
        });
        expect(texts()).toEqual(['own']);
        expect(api.filesystem.writeFile).not.toHaveBeenCalled();
    });
});
