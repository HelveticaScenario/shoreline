// @vitest-environment jsdom
import { act } from 'react';
import type { editor } from 'monaco-editor';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { realTextModel } from '../../app/__tests__/textModel';
import { mount } from '../../__tests__/mount';
import { formatPath } from '../../components/monaco/monacoHelpers';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';

const PATCH = '/ws/live.sl';
const PLAYS = "bass: $saw('c2').lpf(800)\n";
const COMPOSED = "bass: $saw('c2').lpf(1200)\n";

const fakes = vi.hoisted(() => {
    const created: {
        options: Record<string, unknown>;
        decorations: unknown[];
    }[] = [];
    class Range {
        constructor(
            readonly startLineNumber: number,
            readonly startColumn: number,
            readonly endLineNumber: number,
            readonly endColumn: number,
        ) {}
    }
    const monaco = {
        editor: {
            create: (_host: HTMLElement, options: Record<string, unknown>) => {
                const made = { decorations: [] as unknown[], options };
                created.push(made);
                return {
                    createDecorationsCollection: () => ({
                        set: (next: unknown[]) => {
                            made.decorations = next;
                        },
                    }),
                    dispose: () => {},
                    focus: () => {},
                };
            },
            OverviewRulerLane: { Left: 1 },
        },
        Range,
        Uri: { parse: (uri: string) => ({ toString: () => uri }) },
    };
    const song = {
        listener: null as ((state: unknown) => void) | null,
        onState: vi.fn((listener: (state: unknown) => void) => {
            song.listener = listener;
            return () => {
                song.listener = null;
            };
        }),
        preview: vi.fn(),
        state: vi.fn(() => new Promise(() => {})),
    };
    return {
        api: { song },
        created,
        monaco,
    };
});
vi.mock('../../electronAPI', () => ({ default: fakes.api }));
vi.mock('../../hooks/useCustomMonaco', () => ({
    useCustomMonaco: () => fakes.monaco,
}));
vi.mock('../../components/monaco/exampleModels', () => ({
    acquireExampleModel: (_monaco: unknown, code: string) => ({ code }),
    releaseExampleModel: () => {},
}));
vi.mock('../../components/monaco/theme', () => ({
    MONACO_THEME_ID: 'modular-dark',
}));
vi.mock('../../settings/SettingsContext', () => ({
    useSettings: () => ({
        cursorStyle: 'line',
        font: 'Fira Code',
        fontLigatures: false,
        fontSize: 14,
    }),
}));
vi.mock('../../app/moduleSchemasStore', () => ({
    useModuleSchemas: () => [],
}));
vi.mock('../../history/ReadOnlyDiffOverlay.css', () => ({}));
vi.mock('../../components/patchEditor/slotDiffHighlights.css', () => ({}));
vi.mock('../song.css', () => ({}));

import {
    closePatchPreview,
    openCuePreview,
} from '../../history/patchPreviewStore';
import { runSurfaceCommand } from '../../keybindings/surfaceCommands';
import { SongCuePreview } from '../SongCuePreview';

/** The patch editor, showing `PATCH` with unsaved edits over what plays. */
function patchEditor() {
    const swaps = new Set<() => void>();
    let model = realTextModel('// my edits\n' + PLAYS, formatPath(PATCH)).model;
    const ed = {
        focus: vi.fn(),
        getModel: () => model,
        onDidChangeModel: (callback: () => void) => {
            swaps.add(callback);
            return { dispose: () => swaps.delete(callback) };
        },
    };
    return {
        editor: ed as unknown as editor.IStandaloneCodeEditor,
        focus: ed.focus,
        swapTo: (next: editor.ITextModel) => {
            model = next;
            swaps.forEach((callback) => callback());
        },
    };
}

const songEditor = { focus: vi.fn() };

async function open(failures: { ref: string; error: string }[] = []) {
    fakes.api.song.preview.mockResolvedValue({
        against: PLAYS,
        failures,
        text: COMPOSED,
    });
    await act(() =>
        openCuePreview({
            filePath: PATCH,
            label: 'drop-a',
            line: 12,
            ref: 'drop-a',
            returnTo: songEditor,
            script: "cue('drop-a')\n",
        }),
    );
}

const banner = () => document.querySelector('.patch-preview-banner');

afterEach(() => {
    act(closePatchPreview);
    fakes.created.length = 0;
    vi.clearAllMocks();
});

describe('SongCuePreview', () => {
    test('shows the composed patch read-only under a banner naming the cue and its line', async () => {
        mount(<SongCuePreview liveEditor={patchEditor().editor} />);
        await open();
        expect(banner()?.textContent).toContain('Cue drop-a');
        expect(banner()?.textContent).toContain('line 12');
        expect(banner()?.textContent).toContain(
            'Read-only · Esc returns to the buffer',
        );
        expect(banner()?.querySelector('.song-preview-failures')).toBeNull();
        expect(fakes.created[0].options).toMatchObject({
            model: { code: COMPOSED },
            readOnly: true,
        });
        expect(fakes.created[0].decorations.length).toBeGreaterThan(0);
    });

    test('lists the slots that would hold what plays', async () => {
        mount(<SongCuePreview liveEditor={patchEditor().editor} />);
        await open([{ error: 'no scene drop-a', ref: 'drums' }]);
        expect(
            [...banner()!.querySelectorAll('.song-preview-failures li')].map(
                (li) => li.textContent,
            ),
        ).toEqual(['drums: no scene drop-a']);
    });

    test('Esc closes it and hands the focus back to the script', async () => {
        const patch = patchEditor();
        mount(<SongCuePreview liveEditor={patch.editor} />);
        await open();
        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                true,
            );
        });
        expect(banner()).toBeNull();
        expect(songEditor.focus).toHaveBeenCalled();
        expect(patch.focus).not.toHaveBeenCalled();
    });

    test('composes the cue again over the next cue once the song moves on to it', async () => {
        mount(<SongCuePreview liveEditor={patchEditor().editor} />);
        await open();
        const playing = (line: number): SongState => ({
            ...STOPPED_SONG,
            cue: { at: 0, bars: 8, label: 'verse', launch: false, line },
            patchPath: PATCH,
            runId: 1,
            status: 'playing',
        });
        await act(async () => fakes.api.song.listener?.(playing(3)));
        const next = "bass: $saw('e2').lpf(1200)\n";
        fakes.api.song.preview.mockResolvedValue({
            against: "bass: $saw('e2')\n",
            failures: [],
            text: next,
        });
        await act(async () => fakes.api.song.listener?.(playing(4)));
        expect(fakes.api.song.preview).toHaveBeenLastCalledWith(
            PATCH,
            'drop-a',
            "cue('drop-a')\n",
        );
        expect(fakes.created.at(-1)?.options).toMatchObject({
            model: { code: next },
        });
        expect(banner()?.textContent).toContain('Cue drop-a');
    });

    test('closes when the patch editor shows another buffer', async () => {
        const patch = patchEditor();
        mount(<SongCuePreview liveEditor={patch.editor} />);
        await open();
        act(() =>
            patch.swapTo(realTextModel('', formatPath('/ws/other.sl')).model),
        );
        expect(banner()).toBeNull();
    });
});
