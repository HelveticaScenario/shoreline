// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import type { HistoryRow } from '../../../shared/historyTypes';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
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
        zones: Map<string, { afterLineNumber: number; domNode: HTMLElement }>;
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
                    zones: new Map<
                        string,
                        { afterLineNumber: number; domNode: HTMLElement }
                    >(),
                };
                created.push(made);
                let zoneIds = 0;
                return {
                    changeViewZones: (
                        change: (accessor: {
                            addZone: (zone: {
                                afterLineNumber: number;
                                domNode: HTMLElement;
                            }) => string;
                            removeZone: (id: string) => void;
                        }) => void,
                    ) =>
                        change({
                            addZone: (zone) => {
                                const id = String(++zoneIds);
                                made.zones.set(id, zone);
                                return id;
                            },
                            removeZone: (id) => made.zones.delete(id),
                        }),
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
                get: vi.fn(),
                restore: vi.fn(),
                source: vi.fn(),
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
vi.mock('../ReadOnlyDiffOverlay.css', () => ({}));
vi.mock('../../components/patchEditor/slotDiffHighlights.css', () => ({}));

import { registerAuditionHandlers } from '../../audition/auditionActions';
import { runSurfaceCommand } from '../../keybindings/surfaceCommands';
import { setSessionSnapshot } from '../../session/sessionBridge';
import { HistoryPreview } from '../HistoryPreview';
import { closePatchPreview, openHistoryPreview } from '../patchPreviewStore';

const ROW: HistoryRow = {
    bar: 9,
    bpm: 120,
    by: 'Ada',
    facets: ['+pad', 'bass: cutoff 1200'],
    id: 'n',
    kind: 'update',
    labels: [],
    parents: ['u0'],
    scenes: [],
    starred: false,
    ts: Date.now(),
};

/** The live editor over a real model of `FILE` holding `LIVE`. */
function liveEditor() {
    const live = realTextModel(LIVE, formatPath(FILE));
    const swaps = new Set<() => void>();
    let model: editor.ITextModel = live.model;
    const ed = {
        focus: vi.fn(),
        getModel: () => model,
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
        live,
        swapTo,
    };
}

async function open(guest = false, row: HistoryRow = ROW) {
    fakes.api.history.source.mockResolvedValue(NODE);
    await act(() => openHistoryPreview(FILE, row, guest));
}

const SOLO: SessionSnapshot = {
    clockOffsetMs: 0,
    fileTree: [],
    hostName: null,
    peers: [],
    role: null,
    roomCode: null,
    selfId: null,
    selfName: '',
    status: 'disconnected',
    workspaceRoot: null,
};

/** Each Pull zone of the preview: the line it sits after, its button and its message. */
const pullZones = () =>
    [...fakes.created[0].zones.values()].map(
        ({ afterLineNumber, domNode }) => ({
            afterLineNumber,
            button: domNode.querySelector('button')!,
            message: domNode.querySelector('[role="status"]')!.textContent,
            style: domNode.style,
        }),
    );

const banner = () => document.querySelector('.patch-preview-banner');
const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
        (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    );

afterEach(() => {
    act(closePatchPreview);
    fakes.created.length = 0;
    vi.clearAllMocks();
});

describe('HistoryPreview', () => {
    test("shows the node read-only under a banner naming it, the buffer's differences marked", async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        expect(banner()).toBeNull();
        await open();

        expect(banner()?.textContent).toContain('Update');
        expect(banner()?.textContent).toContain('Ada');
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
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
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
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        await open();
        act(() => button('Close preview')!.click());
        expect(banner()).toBeNull();
        expect(focus).toHaveBeenCalled();
        expect(live.text()).toBe(LIVE);
    });

    test('offers no Restore to a session guest', async () => {
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        await open(true);
        expect(banner()).not.toBeNull();
        expect(button('Restore')).toBeUndefined();
    });

    test("Restore loads the node into the buffer and closes, stashing the buffer's unsaved text", async () => {
        const { editor: ed, live } = liveEditor();
        fakes.api.history.get.mockResolvedValue(null);
        fakes.api.history.restore.mockResolvedValue(NODE);
        mount(
            <HistoryPreview
                liveEditor={ed}
                buffers={[
                    {
                        content: LIVE,
                        dirty: true,
                        filePath: FILE,
                        id: FILE,
                        kind: 'file',
                        savedContent: 'saved\n',
                    },
                ]}
            />,
        );
        await open();
        await act(async () => button('Restore')!.click());
        expect(fakes.api.history.restore).toHaveBeenCalledWith(FILE, 'n', LIVE);
        expect(live.text()).toBe(NODE);
        expect(banner()).toBeNull();
    });

    test('closes when the editor shows another buffer', async () => {
        const { editor: ed, swapTo } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        await open();
        expect(banner()).not.toBeNull();
        act(() => swapTo(realTextModel('', formatPath('/ws/other.sl')).model));
        expect(banner()).toBeNull();
        expect(fakes.created[0].dispose).toHaveBeenCalled();
    });

    test('Play auditions the node at the next bar, Shift at the next beat, and stays open; guests too', async () => {
        const handlers = { audition: vi.fn(), back: vi.fn() };
        const unregister = registerAuditionHandlers(handlers);
        const { editor: ed, live } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        await open(true, { ...ROW, scenes: ['drop'] });
        act(() => button('Play this version')!.click());
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: 'drop', nodeId: 'n' },
            'NextBar',
        );
        act(() => {
            button('Play this version')!.dispatchEvent(
                new MouseEvent('click', { bubbles: true, shiftKey: true }),
            );
        });
        expect(handlers.audition).toHaveBeenLastCalledWith(
            expect.objectContaining({ nodeId: 'n' }),
            'NextBeat',
        );
        expect(banner()).not.toBeNull();
        expect(live.text()).toBe(LIVE);
        unregister();
    });

    test('a save plays the update it kept, and one that never played has no Play', async () => {
        const handlers = { audition: vi.fn(), back: vi.fn() };
        const unregister = registerAuditionHandlers(handlers);
        const { editor: ed } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        const save: HistoryRow = { ...ROW, id: 's', kind: 'save' };
        await open(false, { ...save, update: 'u4' });
        act(() => button('Play this version')!.click());
        expect(handlers.audition).toHaveBeenLastCalledWith(
            expect.objectContaining({ nodeId: 'u4' }),
            'NextBar',
        );
        await open(false, save);
        expect(button('Play this version')).toBeUndefined();
        unregister();
    });

    test('offers a Pull above each slot that differs from the buffer, replacing or adding it as one undo step', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { editor: ed, live } = liveEditor();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        await open(true);
        expect(
            pullZones().map((z) => [z.afterLineNumber, z.button.textContent]),
        ).toEqual([
            [0, 'Pull bass'],
            [1, 'Pull pad'],
        ]);
        expect(pullZones()[0].style).toMatchObject({
            pointerEvents: 'auto',
            position: 'relative',
            zIndex: '10',
        });
        expect(pullZones()[1].button.title).toBe('Add pad to the buffer');

        act(() => pullZones()[1].button.click());
        expect(live.text()).toBe(
            "bass: $saw('c2').lpf(800)\n\npad: $sine('c4')\nlead: $sine('c5')\n",
        );
        act(() => {
            vi.runAllTimers();
        });
        expect(pullZones().map((z) => z.button.textContent)).toEqual([
            'Pull bass',
        ]);
        act(() => pullZones()[0].button.click());
        expect(live.text()).toContain("bass: $saw('c2').lpf(1200)\n");
        act(() => {
            vi.runAllTimers();
        });
        expect(pullZones()).toEqual([]);
        live.undo();
        expect(live.text()).toContain("bass: $saw('c2').lpf(800)\n");
        vi.useRealTimers();
    });

    test('shows a refused Pull in its zone, leaving the buffer as it was', async () => {
        const { editor: ed, live } = liveEditor();
        live.type(live.text().length, 'oops: $sine(\n');
        const broken = live.text();
        mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
        await open();
        const pad = () =>
            pullZones().find((z) => z.button.textContent === 'Pull pad')!;
        act(() => pad().button.click());
        expect(pad().message).toBe(
            "Line 3 of the buffer doesn't parse: fix it to add pad",
        );
        expect(live.text()).toBe(broken);
        const padButton = pad().button;
        act(() => setSessionSnapshot(SOLO));
        expect(pad().button).toBe(padButton);
        expect(pad().message).toBe(
            "Line 3 of the buffer doesn't parse: fix it to add pad",
        );
    });

    test("in a session, each Pull's title names the claim it takes, kept current in place", async () => {
        const session: SessionSnapshot = {
            claims: {
                'song.sl': {
                    'track:bass::lpf.0': {
                        mode: 'auto',
                        peerId: 'p-ana',
                        since: 1,
                        slotId: 'track:bass::lpf.0',
                    },
                },
            },
            clockOffsetMs: 0,
            fileTree: [],
            hostName: 'Ada',
            peers: [
                { color: '', id: 'p-ana', name: 'Ana', role: 'guest' },
                { color: '', id: 'p-me', name: 'Me', role: 'guest' },
            ],
            role: 'guest',
            roomCode: 'room',
            selfId: 'p-me',
            selfName: 'Me',
            status: 'connected',
            workspaceRoot: '/ws',
        };
        setSessionSnapshot(session);
        try {
            const { editor: ed } = liveEditor();
            mount(<HistoryPreview liveEditor={ed} buffers={[]} />);
            await open(true);
            expect(pullZones().map((z) => z.button.title)).toEqual([
                "Replace bass in the buffer with this version. Takes Ana's claim on bass, as typing in it would",
                'Add pad to the buffer. Claims pad for you, as typing in it would',
            ]);
            const buttons = pullZones().map((z) => z.button);
            act(() => setSessionSnapshot({ ...session, claims: {} }));
            expect(pullZones().map((z) => z.button)).toEqual(buttons);
            expect(pullZones()[0].button.title).toBe(
                'Replace bass in the buffer with this version. Claims bass for you, as typing in it would',
            );
        } finally {
            setSessionSnapshot(SOLO);
        }
    });
});
