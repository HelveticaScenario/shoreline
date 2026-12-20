// @vitest-environment jsdom
import { act } from 'react';
import type { editor } from 'monaco-editor';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { STOPPED_SONG } from '../../../shared/song/songTypes';
import { mount, unmount } from '../../__tests__/mount';

const { fakes, marks, session } = await vi.hoisted(async () => {
    const made = await import('./songPaneFakes');
    return {
        fakes: made.songPaneFakes(),
        marks: made.songLineMarksFake(),
        session: made.sessionFake(),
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
vi.mock('../songLineMarks', async (actual) => ({
    ...(await actual<typeof import('../songLineMarks')>()),
    SongLineMarks: marks.SongLineMarks,
}));
vi.mock('../../session/sessionBridge', async (actual) => ({
    ...(await actual<typeof import('../../session/sessionBridge')>()),
    isInMultiplayerSession: () => session.inSession,
}));
vi.mock('../../session/sessionControlDrag', async (actual) => ({
    ...(await actual<typeof import('../../session/sessionControlDrag')>()),
    flushPendingAutoClaims: session.flush,
}));

import { executeCommand } from '../../keybindings/commands';
import {
    closePatchPreview,
    usePatchPreview,
} from '../../history/patchPreviewStore';
import { SongPane } from '../SongPane';
import {
    PREVIEW_SONG_CUE_COMMAND,
    RUN_SONG_FROM_CURSOR_COMMAND,
} from '../songCommands';
import {
    PATCH,
    resetPane,
    settle,
    showPane as showPaneOf,
    SONG,
    makeRealModels,
} from './songPaneHarness';

makeRealModels(fakes);
afterEach(() => resetPane(fakes, marks));

const showPane = (read: () => Promise<string>) => showPaneOf(fakes, read);

describe('the song pane as a debugger', () => {
    test("marks the lines of its own patch's song only, until it closes", async () => {
        await showPane(() => Promise.resolve('x\n'));
        const [made] = marks.made;
        expect(made.editor).toBeDefined();
        expect(made.shown.at(-1)).toBeNull();
        const playing = {
            ...STOPPED_SONG,
            cue: { at: 0, bars: 8, label: 'a', launch: false, line: 2 },
            patchPath: PATCH,
            runId: 1,
            startBar: 0,
            status: 'playing' as const,
        };
        act(() => fakes.publish(playing));
        expect(made.shown.at(-1)).toBe(playing);
        act(() => fakes.publish({ ...playing, patchPath: '/ws/other.sl' }));
        expect(made.shown.at(-1)).toBeNull();
        unmount();
        expect(made.disposed).toBe(true);
    });

    test("a cue's gutter button previews it over the patch as the script is now, handing the focus back to the script", async () => {
        let shown: ReturnType<typeof usePatchPreview> = null;
        function Probe() {
            shown = usePatchPreview();
            return null;
        }
        await showPane(() => Promise.resolve("cue('a')\n"));
        mount(
            <>
                <SongPane
                    patchEditor={null}
                    patchPath={PATCH}
                    songPath={SONG}
                />
                <Probe />
            </>,
        );
        await settle();
        const model = fakes.editors.at(-1)!.model as editor.ITextModel;
        act(() => model.setValue("cue('b')\n"));
        const preview = {
            against: 'what plays\n',
            failures: [],
            text: 'b plays\n',
        };
        fakes.api.song.preview.mockResolvedValue(preview);
        await act(async () =>
            marks.made.at(-1)!.preview({ label: 'b', line: 1, ref: 'b' }),
        );
        expect(fakes.api.song.preview).toHaveBeenCalledWith(
            PATCH,
            'b',
            "cue('b')\n",
        );
        expect(shown).toMatchObject({
            ...preview,
            filePath: PATCH,
            kind: 'cue',
            label: 'b',
            line: 1,
        });
        const opened = shown as ReturnType<typeof usePatchPreview>;
        if (opened?.kind === 'cue') {
            opened.returnTo.focus();
        }
        expect(fakes.editors.at(-1)!.focusEditor).toHaveBeenCalled();
        act(closePatchPreview);
    });

    test("Run from Cursor plays the script as it is from the cursor's line, saying why it could not", async () => {
        const { model, root } = await showPane(() => Promise.resolve('x\n'));
        act(() => model.setValue("cue('a');\ncue('b');\n"));
        fakes.editors[0].position = { column: 3, lineNumber: 2 };
        fakes.api.song.seek.mockResolvedValue({
            line: 2,
            message: 'The song never reaches this line.',
        });
        await act(
            async () => void executeCommand(RUN_SONG_FROM_CURSOR_COMMAND),
        );
        expect(fakes.api.song.seek).toHaveBeenCalledWith(
            PATCH,
            "cue('a');\ncue('b');\n",
            2,
        );
        expect(root.querySelector('.song-message')!.textContent).toBe(
            'The song never reaches this line. (line 2)',
        );
        fakes.api.song.seek.mockResolvedValue(null);
        await act(
            async () => void executeCommand(RUN_SONG_FROM_CURSOR_COMMAND),
        );
        expect(root.querySelector('.song-message')).toBeNull();
    });

    test('in a session, Run from Cursor waits for the edits on their way', async () => {
        session.inSession = true;
        try {
            await showPane(() => Promise.resolve('x\n'));
            fakes.editors[0].position = { column: 1, lineNumber: 1 };
            session.flush.mockResolvedValueOnce(false);
            await act(
                async () => void executeCommand(RUN_SONG_FROM_CURSOR_COMMAND),
            );
            expect(fakes.api.song.seek).not.toHaveBeenCalled();
            fakes.api.song.seek.mockResolvedValue(null);
            await act(
                async () => void executeCommand(RUN_SONG_FROM_CURSOR_COMMAND),
            );
            expect(fakes.api.song.seek).toHaveBeenCalledWith(PATCH, 'x\n', 1);
        } finally {
            session.inSession = false;
        }
    });

    test("Preview Cue at Cursor previews the cue on the cursor's line, or says there is none", async () => {
        const { model, root } = await showPane(() => Promise.resolve('x\n'));
        act(() =>
            model.setValue(
                "export async function arrange() {\n    await cue('verse', { bars: 8 });\n}\n",
            ),
        );
        fakes.api.song.preview.mockResolvedValue({
            against: '',
            failures: [],
            text: '',
        });
        fakes.editors[0].position = { column: 1, lineNumber: 1 };
        await act(async () => void executeCommand(PREVIEW_SONG_CUE_COMMAND));
        expect(fakes.api.song.preview).not.toHaveBeenCalled();
        expect(root.querySelector('.song-message')!.textContent).toContain(
            'no cue',
        );
        fakes.editors[0].position = { column: 1, lineNumber: 2 };
        await act(async () => void executeCommand(PREVIEW_SONG_CUE_COMMAND));
        expect(fakes.api.song.preview).toHaveBeenCalledWith(
            PATCH,
            'verse',
            model.getValue(),
        );
        act(closePatchPreview);
    });

    test('Hold, Resume and Step act on its song, and a refused Step shows why', async () => {
        const { root } = await showPane(() => Promise.resolve('x\n'));
        const playing = {
            ...STOPPED_SONG,
            cue: { at: 0, bars: 8, label: 'a', launch: false, line: 1 },
            patchPath: PATCH,
            runId: 1,
            startBar: 0,
            status: 'playing' as const,
        };
        act(() => fakes.publish(playing));
        const click = (selector: string, shiftKey = false) =>
            act(async () =>
                root
                    .querySelector(selector)!
                    .dispatchEvent(
                        new MouseEvent('click', { bubbles: true, shiftKey }),
                    ),
            );
        await click('.song-hold', true);
        expect(fakes.api.song.hold).toHaveBeenCalledWith(PATCH, 'NextBeat');
        act(() => fakes.publish({ ...playing, held: true }));
        await click('.song-hold');
        expect(fakes.api.song.resume).toHaveBeenCalledWith(PATCH, 'NextBar');
        fakes.api.song.step.mockResolvedValue({
            message: 'The song has no cue after this one.',
        });
        await click('.song-step');
        expect(fakes.api.song.step).toHaveBeenCalledWith(PATCH, 'NextBar');
        expect(root.querySelector('.song-message')!.textContent).toBe(
            'The song has no cue after this one.',
        );
    });
});
