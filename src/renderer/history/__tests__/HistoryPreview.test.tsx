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
        focus: ReturnType<typeof vi.fn>;
        marks: unknown[];
        dispose: ReturnType<typeof vi.fn>;
        setPosition: ReturnType<typeof vi.fn>;
        setScrollTop: ReturnType<typeof vi.fn>;
        updateOptions: ReturnType<typeof vi.fn>;
    }[] = [];
    const monaco = {
        editor: {
            create: (_host: HTMLElement, options: Record<string, unknown>) => {
                const made = {
                    dispose: vi.fn(),
                    focus: vi.fn(),
                    marks: [] as unknown[],
                    options,
                    setPosition: vi.fn(),
                    setScrollTop: vi.fn(),
                    updateOptions: vi.fn(),
                };
                created.push(made);
                return {
                    dispose: made.dispose,
                    focus: made.focus,
                    getTopForLineNumber: (line: number) => line * 10,
                    setPosition: made.setPosition,
                    setScrollTop: made.setScrollTop,
                    show: (highlights: unknown[]) => {
                        made.marks = highlights;
                    },
                    updateOptions: made.updateOptions,
                };
            },
        },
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
        schemas: [],
        settings: {
            cursorStyle: 'line',
            font: 'Fira Code',
            fontLigatures: false,
            fontSize: 14,
        },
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
    useSettings: () => fakes.settings,
}));
vi.mock('../../app/moduleSchemasStore', () => ({
    useModuleSchemas: () => fakes.schemas,
}));
vi.mock('../HistoryPanel.css', () => ({}));
vi.mock('../HistoryPreview.css', () => ({}));
vi.mock('../../components/monaco/dirtyMarks', () => ({
    createDirtyMarks: (ed: { show: unknown }) => ({ show: ed.show }),
}));

import {
    DEFAULT_KEYMAP,
    type DefaultKeybinding,
} from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';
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

async function open(text = NODE) {
    fakes.api.history.source.mockResolvedValue(text);
    await act(() => openHistoryPreview(FILE, ROW));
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
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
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
        expect(preview.marks).toHaveLength(3);
    });

    test('Esc closes it, focusing the live editor, whose model never changed', async () => {
        const { editor: ed, focus, live } = liveEditor();
        const version = live.model.getAlternativeVersionId();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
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

    test('names the key that closes it, if one does', async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open();
        const bind = (keymap: readonly DefaultKeybinding[]) =>
            act(() =>
                installKeymap(mergeKeymap(keymap, [], 'other')).dispose(),
            );
        bind(DEFAULT_KEYMAP);
        expect(banner()!.textContent).toMatch(/Esc\w* returns to the buffer/);
        bind([]);
        expect(banner()!.textContent).not.toContain('returns to the buffer');
    });

    test('Close returns to the buffer too', async () => {
        const { editor: ed, focus, live } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open();
        act(() => button('Close preview')!.click());
        expect(banner()).toBeNull();
        expect(focus).toHaveBeenCalled();
        expect(live.text()).toBe(LIVE);
    });

    test('closes when the live editor takes the focus, so no typing goes unseen', async () => {
        const { editor: ed, takeFocus } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open();
        expect(banner()).not.toBeNull();
        act(takeFocus);
        expect(banner()).toBeNull();
    });

    test('stays closed when the live editor takes the focus before the update arrives', async () => {
        const { editor: ed, takeFocus } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        let arrive: (text: string) => void = () => {};
        fakes.api.history.source.mockReturnValueOnce(
            new Promise<string>((resolve) => {
                arrive = resolve;
            }),
        );
        const opening = openHistoryPreview(FILE, ROW);
        act(takeFocus);
        await act(async () => {
            arrive(NODE);
            await opening;
        });
        expect(banner()).toBeNull();
        expect(fakes.created).toHaveLength(0);
    });

    test('closes as the window joins or leaves a session as a guest', async () => {
        const { editor: ed } = liveEditor();
        const show = (guest: boolean) =>
            mount(
                <HistoryPreview liveEditor={ed} shared={false} guest={guest} />,
            );
        show(false);
        for (const guest of [true, false]) {
            await open();
            expect(banner()).not.toBeNull();
            show(guest);
            expect(banner()).toBeNull();
        }
    });

    test('offers no Restore to a session guest', async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest />);
        await open();
        expect(banner()).not.toBeNull();
        expect(button('Restore')).toBeUndefined();
    });

    test('Restore loads the update into the buffer and closes', async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.holds.mockResolvedValue(true);
        fakes.api.history.restore.mockResolvedValue(NODE);
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open();
        await act(async () => button('Restore')!.click());
        expect(fakes.api.history.holds).toHaveBeenCalledWith(FILE, LIVE);
        expect(fakes.api.history.restore).toHaveBeenCalledWith(FILE, 'n');
        expect(live.text()).toBe(NODE);
        expect(banner()).toBeNull();
    });

    test.each([
        ['finds no such update', () => Promise.resolve(null)],
        ['fails', () => Promise.reject(new Error('timed out'))],
    ])(
        'says so when a Restore %s, and lets it be tried again',
        async (_, answer) => {
            const error = vi
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const { editor: ed, live } = liveEditor();
            fakes.api.history.holds.mockResolvedValue(true);
            fakes.api.history.restore.mockImplementationOnce(answer);
            mount(
                <HistoryPreview liveEditor={ed} shared={false} guest={false} />,
            );
            await open();
            await act(async () => button('Restore')!.click());
            expect(
                document.querySelector('[role="alert"]')?.textContent,
            ).toContain("Couldn't restore");
            expect(live.text()).toBe(LIVE);

            fakes.api.history.restore.mockResolvedValue(NODE);
            await act(async () => button('Restore')!.click());
            expect(live.text()).toBe(NODE);
            expect(banner()).toBeNull();
            error.mockRestore();
        },
    );

    test('opening the same update again leaves a Restore on its way', async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.holds.mockResolvedValue(true);
        let answer: (text: string) => void = () => {};
        fakes.api.history.restore.mockReturnValueOnce(
            new Promise<string>((resolve) => {
                answer = resolve;
            }),
        );
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open();
        await act(async () => button('Restore')!.click());
        await open();
        await act(async () => answer(NODE));
        expect(live.text()).toBe(NODE);
        expect(banner()).toBeNull();
    });

    test.each(['holds', 'restore'] as const)(
        'restores nothing once closed while %s is on its way',
        async (request) => {
            const { editor: ed, live } = liveEditor();
            const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
            fakes.api.history.holds.mockResolvedValue(true);
            let answer: (value: unknown) => void = () => {};
            fakes.api.history[request].mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                }),
            );
            mount(
                <HistoryPreview liveEditor={ed} shared={false} guest={false} />,
            );
            await open();
            await act(async () => button('Restore')!.click());
            act(closeHistoryPreview);
            await act(async () => answer(request === 'holds' ? false : NODE));
            expect(live.text()).toBe(LIVE);
            expect(confirm).not.toHaveBeenCalled();
            expect(fakes.api.history.undoRestore).toHaveBeenCalledTimes(
                fakes.api.history.restore.mock.calls.length,
            );
            confirm.mockRestore();
        },
    );

    test('asks before a Restore replaces code that never played', async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.holds.mockResolvedValue(false);
        fakes.api.history.restore.mockResolvedValue(NODE);
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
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
        mount(<HistoryPreview liveEditor={ed} shared guest={false} />);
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
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open();
        expect(banner()).not.toBeNull();
        act(() => swapTo(realTextModel('', formatPath('/ws/other.sl')).model));
        expect(banner()).toBeNull();
        expect(fakes.created[0].dispose).toHaveBeenCalled();
    });

    test('stays closed once its buffer closed, when the same file opens again', async () => {
        const show = (ed: editor.IStandaloneCodeEditor | null) =>
            mount(
                <HistoryPreview liveEditor={ed} shared={false} guest={false} />,
            );
        show(liveEditor().editor);
        await open();
        expect(banner()).not.toBeNull();
        show(null);
        show(liveEditor().editor);
        expect(banner()).toBeNull();
    });

    test('opens a few lines above the first change', async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open(`${'// intro\n'.repeat(20)}${NODE}`);
        const [preview] = fakes.created;
        expect(preview.setPosition).toHaveBeenCalledWith({
            column: 1,
            lineNumber: 21,
        });
        expect(preview.setScrollTop.mock.calls).toEqual([[180]]);
    });

    test('opens at the top when nothing differs from the buffer', async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} shared={false} guest={false} />);
        await open(LIVE);
        expect(fakes.created[0].setScrollTop).not.toHaveBeenCalled();
    });

    test('takes a new appearance without taking the focus or its place again', async () => {
        const { editor: ed } = liveEditor();
        const { settings } = fakes;
        const show = () =>
            mount(
                <HistoryPreview liveEditor={ed} shared={false} guest={false} />,
            );
        show();
        await open();
        fakes.settings = { ...settings, fontSize: 20 };
        show();
        expect(fakes.created).toHaveLength(1);
        const [preview] = fakes.created;
        expect(preview.updateOptions).toHaveBeenLastCalledWith(
            expect.objectContaining({ fontSize: 20 }),
        );
        expect(preview.focus).toHaveBeenCalledOnce();
        fakes.settings = settings;
    });
});
