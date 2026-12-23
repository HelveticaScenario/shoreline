// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import type { HistoryRow } from '../../../shared/historyTypes';
import { realTextModel } from '../../app/__tests__/textModel';
import { mount } from '../../__tests__/mount';
import { formatPath } from '../../components/monaco/monacoHelpers';

const FILE = '/ws/song.sl';
const LIVE = "bass: $saw('c2').lpf(800)\nlead: $sine('c5')\n";
const NODE = "bass: $saw('c2').lpf(1200)\npad: $sine('c4')\n";

const fakes = vi.hoisted(() => {
    const created: {
        options: Record<string, unknown>;
        decorations: unknown[];
        focus: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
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
            OverviewRulerLane: { Left: 1 },
            create: (_host: HTMLElement, options: Record<string, unknown>) => {
                const made = {
                    decorations: [] as unknown[],
                    dispose: vi.fn(),
                    focus: vi.fn(),
                    options,
                };
                created.push(made);
                return {
                    createDecorationsCollection: () => ({
                        set: (next: unknown[]) => {
                            made.decorations = next;
                        },
                    }),
                    dispose: made.dispose,
                    focus: made.focus,
                };
            },
        },
        Range,
        Uri: { parse: (uri: string) => ({ toString: () => uri }) },
    };
    return {
        api: {
            history: {
                holds: vi.fn(),
                restore: vi.fn(),
                source: vi.fn(),
                undoRestore: vi.fn(async () => {}),
            },
        },
        created,
        monaco,
        released: vi.fn(),
    };
});
vi.mock('../../electronAPI', () => ({ default: fakes.api }));
vi.mock('../../hooks/useCustomMonaco', () => ({
    useCustomMonaco: () => fakes.monaco,
}));
vi.mock('../../components/monaco/exampleModels', () => ({
    acquireExampleModel: (_monaco: unknown, code: string) => ({ code }),
    releaseExampleModel: fakes.released,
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
vi.mock('../HistoryPanel.css', () => ({}));
vi.mock('../HistoryPreview.css', () => ({}));
vi.mock('../../components/patchEditor/slotDiffHighlights.css', () => ({}));

import { runSurfaceCommand } from '../../keybindings/surfaceCommands';
import { HistoryPreview } from '../HistoryPreview';
import {
    closeHistoryPreview,
    openHistoryPreview,
} from '../historyPreviewStore';

const ROW: HistoryRow = {
    bar: 9,
    bpm: 120,
    facets: ['+pad', 'bass: cutoff 1200'],
    id: 'n',
    labels: [],
    prev: 'u0',
    starred: false,
    ts: Date.now(),
};

/** The live editor over a real model of `FILE` holding `LIVE`. */
function liveEditor() {
    const live = realTextModel(LIVE, formatPath(FILE));
    const swaps = new Set<() => void>();
    const focuses = new Set<() => void>();
    let model: editor.ITextModel = live.model;
    const ed = {
        focus: vi.fn(),
        getModel: () => model,
        onDidFocusEditorText: (callback: () => void) => {
            focuses.add(callback);
            return { dispose: () => focuses.delete(callback) };
        },
        onDidChangeModel: (callback: () => void) => {
            swaps.add(callback);
            return { dispose: () => swaps.delete(callback) };
        },
    };
    const swapTo = (next: editor.ITextModel) => {
        model = next;
        swaps.forEach((callback) => callback());
    };
    return {
        editor: ed as unknown as editor.IStandaloneCodeEditor,
        focus: ed.focus,
        /** Something else gives the live editor the focus. */
        takeFocus: () => focuses.forEach((callback) => callback()),
        live,
        swapTo,
    };
}

async function open(guest = false) {
    fakes.api.history.source.mockResolvedValue(NODE);
    await act(() => openHistoryPreview(FILE, ROW, guest));
}

const banner = () => document.querySelector('.history-preview-banner');
const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
        (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    );

afterEach(() => {
    act(closeHistoryPreview);
    fakes.created.length = 0;
    vi.clearAllMocks();
});

describe('HistoryPreview', () => {
    test("shows the update read-only under a banner naming it, the buffer's differences marked", async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        expect(banner()).toBeNull();
        await open();

        expect(banner()?.textContent).toContain('Update');
        expect(
            [...banner()!.querySelectorAll('.history-chip')].map(
                (c) => c.textContent,
            ),
        ).toEqual(['+pad', 'bass: cutoff 1200']);
        expect(button('Restore')).toBeDefined();
        expect(button('Close preview')).toBeDefined();

        const [preview] = fakes.created;
        expect(preview.options).toMatchObject({
            domReadOnly: true,
            model: { code: NODE },
            readOnly: true,
        });
        expect(preview.focus).toHaveBeenCalled();
        expect(preview.decorations.length).toBeGreaterThan(0);
    });

    test('Esc closes it, focusing the live editor, whose model never changed', async () => {
        const { editor: ed, focus, live } = liveEditor();
        const version = live.model.getAlternativeVersionId();
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open();

        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                true,
            );
        });
        expect(banner()).toBeNull();
        expect(focus).toHaveBeenCalled();
        expect(fakes.created[0].dispose).toHaveBeenCalled();
        expect(fakes.released).toHaveBeenCalledWith(NODE);
        expect(live.text()).toBe(LIVE);
        expect(live.model.getAlternativeVersionId()).toBe(version);
        expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
            false,
        );
    });

    test('Close returns to the buffer too', async () => {
        const { editor: ed, focus, live } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open();
        act(() => button('Close preview')!.click());
        expect(banner()).toBeNull();
        expect(focus).toHaveBeenCalled();
        expect(live.text()).toBe(LIVE);
    });

    test('closes when the live editor takes the focus, so no typing goes unseen', async () => {
        const { editor: ed, takeFocus } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open();
        expect(banner()).not.toBeNull();
        act(takeFocus);
        expect(banner()).toBeNull();
    });

    test('offers no Restore to a session guest', async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open(true);
        expect(banner()).not.toBeNull();
        expect(button('Restore')).toBeUndefined();
    });

    test('Restore loads the update into the buffer and closes', async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.holds.mockResolvedValue(true);
        fakes.api.history.restore.mockResolvedValue(NODE);
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open();
        await act(async () => button('Restore')!.click());
        expect(fakes.api.history.holds).toHaveBeenCalledWith(FILE, LIVE);
        expect(fakes.api.history.restore).toHaveBeenCalledWith(FILE, 'n');
        expect(live.text()).toBe(NODE);
        expect(banner()).toBeNull();
    });

    test('asks before a Restore replaces code that never played', async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.holds.mockResolvedValue(false);
        fakes.api.history.restore.mockResolvedValue(NODE);
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open();
        await act(async () => button('Restore')!.click());
        expect(confirm).toHaveBeenCalledWith(
            expect.stringContaining("haven't played"),
        );
        expect(fakes.api.history.restore).not.toHaveBeenCalled();
        expect(live.text()).toBe(LIVE);

        confirm.mockReturnValue(true);
        await act(async () => button('Restore')!.click());
        expect(live.text()).toBe(NODE);
        confirm.mockRestore();
    });

    test('asks before a Restore replaces a buffer other players edit', async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.restore.mockResolvedValue(NODE);
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        mount(<HistoryPreview liveEditor={ed} shared />);
        await open();
        await act(async () => button('Restore')!.click());
        expect(confirm).toHaveBeenCalledOnce();
        expect(fakes.api.history.restore).not.toHaveBeenCalled();
        expect(live.text()).toBe(LIVE);
        expect(banner()).not.toBeNull();

        confirm.mockReturnValue(true);
        await act(async () => button('Restore')!.click());
        expect(live.text()).toBe(NODE);
        confirm.mockRestore();
    });

    test('closes when the editor shows another buffer', async () => {
        const { editor: ed, swapTo } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} />);
        await open();
        expect(banner()).not.toBeNull();
        act(() => swapTo(realTextModel('', formatPath('/ws/other.sl')).model));
        expect(banner()).toBeNull();
        expect(fakes.created[0].dispose).toHaveBeenCalled();
    });
});
