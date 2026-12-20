// @vitest-environment jsdom
import { act } from 'react';
import type { editor } from 'monaco-editor';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { STOPPED_SONG } from '../../../shared/song/songTypes';
import { realTextModel } from '../../app/__tests__/textModel';
import { formatPath } from '../../components/monaco/monacoHelpers';
import { mount, unmount } from '../../__tests__/mount';

const PATCH = '/ws/live.sl';
const SONG = '/ws/live.song.ts';

const fakes = vi.hoisted(() => {
    type Listener = () => void;
    const listeners = () => {
        const set = new Set<Listener>();
        return {
            fire: () => set.forEach((l) => l()),
            on: (l: Listener) => {
                set.add(l);
                return { dispose: () => set.delete(l) };
            },
        };
    };
    const editors: {
        focus: ReturnType<typeof listeners>;
        blur: ReturnType<typeof listeners>;
        setPosition: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
        model: unknown;
    }[] = [];
    const models = new Map<string, { dispose(): void }>();
    const fileChanges = new Set<
        (change: { filePath: string; content: string }) => void
    >();
    const monaco = {
        editor: {
            create: (_host: HTMLElement, options: { model: unknown }) => {
                const made = {
                    blur: listeners(),
                    dispose: vi.fn(),
                    focus: listeners(),
                    model: options.model,
                    setPosition: vi.fn(),
                };
                editors.push(made);
                return {
                    dispose: made.dispose,
                    focus: () => {},
                    onDidBlurEditorText: made.blur.on,
                    onDidFocusEditorText: made.focus.on,
                    revealLineInCenter: () => {},
                    setPosition: made.setPosition,
                    updateOptions: () => {},
                };
            },
            createModel: (text: string, _language: string, uri: string) => {
                const model = fakes.makeModel(text, uri);
                models.set(uri, model);
                return model;
            },
            getModel: (uri: string) => models.get(uri) ?? null,
        },
        Uri: { parse: (uri: string) => uri },
    };
    return {
        api: {
            filesystem: {
                onFileChanged: (
                    listener: (change: {
                        filePath: string;
                        content: string;
                    }) => void,
                ) => {
                    fileChanges.add(listener);
                    return () => fileChanges.delete(listener);
                },
                readFile: vi.fn(),
                writeFile: vi.fn(),
            },
            song: {
                onState: vi.fn(() => () => {}),
                show: vi.fn(async () => {}),
                start: vi.fn(),
                state: vi.fn(),
                stop: vi.fn(),
            },
        },
        editors,
        fileChanges,
        makeModel: null as unknown as (
            text: string,
            uri: string,
        ) => {
            dispose(): void;
        },
        models,
        monaco,
    };
});
vi.mock('../../electronAPI', () => ({ default: fakes.api }));
vi.mock('../../hooks/useCustomMonaco', () => ({
    useCustomMonaco: () => fakes.monaco,
}));
vi.mock('../../settings/SettingsContext', () => ({
    useSettings: () => ({
        cursorStyle: 'line',
        font: 'Fira Code',
        fontLigatures: false,
        fontSize: 14,
    }),
}));
vi.mock('../../keybindings/contextKeyBootstrap', () => ({
    bindEditorFocus: () => () => {},
}));
vi.mock('../SongPane.css', () => ({}));
const session = vi.hoisted(() => ({
    flush: vi.fn(async () => true),
    inSession: false,
}));
vi.mock('../../session/sessionBridge', async (actual) => ({
    ...(await actual<typeof import('../../session/sessionBridge')>()),
    isInMultiplayerSession: () => session.inSession,
}));
vi.mock('../../session/sessionControlDrag', async (actual) => ({
    ...(await actual<typeof import('../../session/sessionControlDrag')>()),
    flushPendingAutoClaims: session.flush,
}));

import { contextKeys } from '../../keybindings/contextKey';
import { executeCommand } from '../../keybindings/commands';
import { getActiveEditor, setActiveEditor } from '../../keybindings/dispatch';
import { SongPane } from '../SongPane';
import { RUN_SONG_COMMAND, SAVE_SONG_COMMAND } from '../songCommands';
import { setSongPaneOpen, useSongPaneOpen } from '../songPaneStore';
import { SONG_TEMPLATE } from '../songTemplate';

fakes.makeModel = (text, uri) => realTextModel(text, uri).model;

afterEach(() => {
    fakes.models.forEach((model) => model.dispose());
    fakes.models.clear();
    fakes.editors.length = 0;
    vi.clearAllMocks();
    localStorage.clear();
});

const settle = () => act(async () => {});

async function showPane(read: () => Promise<string>) {
    fakes.api.filesystem.readFile.mockImplementation(read);
    fakes.api.filesystem.writeFile.mockResolvedValue({ success: true });
    fakes.api.song.state.mockResolvedValue(STOPPED_SONG);
    const root = mount(
        <SongPane patchEditor={null} patchPath={PATCH} songPath={SONG} />,
    );
    await settle();
    const model = fakes.editors.at(-1)!.model as editor.ITextModel;
    return { model, root };
}

describe('SongPane', () => {
    test('a patch without a song gets one from the template', async () => {
        const { model, root } = await showPane(() =>
            Promise.reject(new Error('ENOENT')),
        );
        expect(fakes.api.filesystem.writeFile).toHaveBeenCalledWith(
            SONG,
            SONG_TEMPLATE,
            '',
        );
        expect(model.getValue()).toBe(SONG_TEMPLATE);
        expect(root.querySelector('.song-pane-title')!.textContent).toBe(
            'live.song.ts',
        );
    });

    test('edits mark the script unsaved until Save writes it over what was read', async () => {
        const { model, root } = await showPane(() =>
            Promise.resolve('export async function arrange() {}\n'),
        );
        expect(root.querySelector('.song-pane-dirty')).toBeNull();
        act(() => model.setValue('export async function arrange() { }\n'));
        expect(root.querySelector('.song-pane-dirty')).not.toBeNull();
        await act(async () => void executeCommand(SAVE_SONG_COMMAND));
        expect(fakes.api.filesystem.writeFile).toHaveBeenCalledWith(
            SONG,
            'export async function arrange() { }\n',
            'export async function arrange() {}\n',
        );
        expect(root.querySelector('.song-pane-dirty')).toBeNull();
    });

    test('a save over a script changed on disk says so', async () => {
        const { model, root } = await showPane(() => Promise.resolve('a\n'));
        act(() => model.setValue('b\n'));
        fakes.api.filesystem.writeFile.mockResolvedValue({
            conflict: true,
            success: false,
        });
        await act(async () => void executeCommand(SAVE_SONG_COMMAND));
        expect(root.querySelector('.song-message')!.textContent).toBe(
            `${SONG} changed on disk; it was not saved`,
        );
    });

    test('Play and the run command play the script as it is in the editor', async () => {
        const { model, root } = await showPane(() => Promise.resolve('x\n'));
        act(() => model.setValue('y\n'));
        fakes.api.song.start.mockResolvedValue(null);
        await act(async () =>
            root.querySelector<HTMLElement>('.song-play')!.click(),
        );
        await act(async () => void executeCommand(RUN_SONG_COMMAND));
        expect(fakes.api.song.start.mock.calls).toEqual([
            [PATCH, 'y\n'],
            [PATCH, 'y\n'],
        ]);
    });

    test('in a session, Play waits for the edits on their way and is refused when they do not arrive', async () => {
        session.inSession = true;
        try {
            const { root } = await showPane(() => Promise.resolve('x\n'));
            fakes.api.song.start.mockResolvedValue(null);
            await act(async () => void executeCommand(RUN_SONG_COMMAND));
            expect(session.flush).toHaveBeenCalledTimes(1);
            expect(fakes.api.song.start).toHaveBeenCalledTimes(1);

            session.flush.mockResolvedValueOnce(false);
            await act(async () => void executeCommand(RUN_SONG_COMMAND));
            expect(fakes.api.song.start).toHaveBeenCalledTimes(1);
            expect(root.querySelector('.song-message')!.textContent).toBe(
                'Your latest edits have not reached the session yet; play again.',
            );
        } finally {
            session.inSession = false;
        }
    });

    test('a refused Play shows why, and its line moves the cursor there', async () => {
        const { root } = await showPane(() => Promise.resolve('x\n'));
        fakes.api.song.start.mockResolvedValue({
            line: 3,
            message: 'cue needs bars',
        });
        await act(async () => void executeCommand(RUN_SONG_COMMAND));
        expect(root.querySelector('.song-message')!.textContent).toBe(
            'cue needs bars (line 3)',
        );
        act(() => root.querySelector<HTMLElement>('.song-line')!.click());
        expect(fakes.editors[0].setPosition).toHaveBeenCalledWith({
            column: 1,
            lineNumber: 3,
        });
    });

    test('takes editor commands while focused and hands them back on blur', async () => {
        const patchEditor = {} as editor.IStandaloneCodeEditor;
        fakes.api.filesystem.readFile.mockResolvedValue('x\n');
        fakes.api.song.state.mockResolvedValue(STOPPED_SONG);
        mount(
            <SongPane
                patchEditor={patchEditor}
                patchPath={PATCH}
                songPath={SONG}
            />,
        );
        await settle();
        const [song] = fakes.editors;
        setActiveEditor(patchEditor);
        song.focus.fire();
        expect(contextKeys.get('songEditorFocus')).toBe(true);
        expect(getActiveEditor()).not.toBe(patchEditor);
        song.blur.fire();
        expect(contextKeys.get('songEditorFocus')).toBe(false);
        expect(getActiveEditor()).toBe(patchEditor);
    });

    test('follows the file on disk while saved, and keeps unsaved edits over a change', async () => {
        const { model, root } = await showPane(() => Promise.resolve('a\n'));
        const change = (content: string) =>
            act(() =>
                fakes.fileChanges.forEach((listener) =>
                    listener({ content, filePath: SONG }),
                ),
            );
        change('b\n');
        expect(model.getValue()).toBe('b\n');
        expect(root.querySelector('.song-pane-dirty')).toBeNull();
        act(() => model.setValue('mine\n'));
        change('c\n');
        expect(model.getValue()).toBe('mine\n');
        expect(root.querySelector('.song-message')!.textContent).toBe(
            'live.song.ts changed on disk; saving writes your edits over it',
        );
        await act(async () => void executeCommand(SAVE_SONG_COMMAND));
        expect(fakes.api.filesystem.writeFile).toHaveBeenLastCalledWith(
            SONG,
            'mine\n',
            'c\n',
        );
    });

    test('leaves a model it did not make when it closes', async () => {
        const uri = formatPath(SONG);
        const held = fakes.makeModel('held\n', uri) as editor.ITextModel;
        fakes.models.set(uri, held);
        const { model } = await showPane(() => Promise.resolve('held\n'));
        expect(model).toBe(held);
        unmount();
        expect(held.isDisposed()).toBe(false);
    });

    test('tells Main it shows the script while it shows it', async () => {
        await showPane(() => Promise.resolve('x\n'));
        expect(fakes.api.song.show.mock.calls).toEqual([[PATCH, true]]);
        unmount();
        expect(fakes.api.song.show.mock.calls).toEqual([
            [PATCH, true],
            [PATCH, false],
        ]);
    });

    test('the close button closes the pane', async () => {
        let open: boolean | undefined;
        function Open() {
            open = useSongPaneOpen(PATCH);
            return null;
        }
        setSongPaneOpen(PATCH, true);
        const { root } = await showPane(() => Promise.resolve('x\n'));
        mount(
            <>
                <SongPane
                    patchEditor={null}
                    patchPath={PATCH}
                    songPath={SONG}
                />
                <Open />
            </>,
        );
        expect(open).toBe(true);
        act(() => root.querySelector<HTMLElement>('.song-pane-close')!.click());
        expect(open).toBe(false);
    });
});
