// @vitest-environment jsdom

import { act } from 'react';
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
    vi,
} from 'vitest';
import type {
    ContextMenuAction,
    ContextMenuOptions,
} from '../../../shared/ipcTypes';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { mount, unmount } from '../../__tests__/mount';

const api = vi.hoisted(() => {
    const listeners = {
        change: new Set<(filePath: string) => void>(),
        menu: new Set<(action: ContextMenuAction) => void>(),
    };
    const subscribe =
        <T,>(set: Set<T>) =>
        (callback: T) => {
            set.add(callback);
            return () => set.delete(callback);
        };
    return {
        default: {
            onContextMenuCommand: subscribe(listeners.menu),
            showContextMenu: vi.fn<(options: ContextMenuOptions) => void>(),
            history: {
                get: vi.fn(),
                onChange: subscribe(listeners.change),
                source: vi.fn(),
                tag: vi.fn(),
            },
        },
        listeners,
    };
});
vi.mock('../../electronAPI', () => ({ default: api.default }));
vi.mock('../HistoryPanel.css', () => ({}));

import {
    bindPanelCommands,
    runSurfaceCommand,
} from '../../keybindings/surfaceCommands';
import { HistoryPanel } from '../HistoryPanel';
import { closeHistoryPreview } from '../historyPreviewStore';

const FILE = '/ws/song.sl';

const row = (over: Partial<HistoryRow> & Pick<HistoryRow, 'id'>) =>
    ({
        facets: [],
        labels: [],
        prev: null,
        starred: false,
        ts: 0,
        ...over,
    }) satisfies HistoryRow;

/** A first update that `u1`, starred, and `u2`, labelled, both follow; `u3` follows `u2`. */
const VIEW: HistoryView = {
    rows: [
        row({ id: 'u3', prev: 'u2', ts: 5 }),
        row({
            bar: 9,
            bpm: 120,
            by: 'Gus',
            facets: ['+pad', 'bass: cutoff 800', '+2 more'],
            id: 'u2',
            labels: ['chorus'],
            prev: 'u0',
            ts: 4,
        }),
        row({
            facets: ['−lead'],
            id: 'u1',
            prev: 'u0',
            starred: true,
            ts: 3,
        }),
        row({ id: 'u0', ts: 1 }),
    ],
    sounding: 'u2',
};

const flush = () => act(async () => {});

async function show(
    props: { target?: string | null; guest?: boolean } = {},
): Promise<HTMLElement> {
    const container = mount(
        <HistoryPanel
            target={props.target === undefined ? FILE : props.target}
            guest={props.guest ?? false}
        />,
    );
    await flush();
    return container;
}

function chooseView(container: HTMLElement, label: string): void {
    const tab = [...container.querySelectorAll('[role="tab"]')].find(
        (t) => t.textContent === label,
    ) as HTMLButtonElement;
    act(() => tab.click());
}

const ids = (container: HTMLElement) =>
    [...container.querySelectorAll('.history-row')].map(
        (r) => (r as HTMLElement).dataset.id,
    );
const rowEl = (container: HTMLElement, id: string) =>
    container.querySelector(`.history-row[data-id="${id}"]`) as HTMLElement;

// jsdom lays nothing out: the list is 600 px tall and a row 40.
beforeAll(() => {
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
});
afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

beforeEach(() => {
    api.default.showContextMenu.mockClear();
    window.localStorage.clear();
    api.default.history.get.mockReset().mockResolvedValue(VIEW);
    api.default.history.tag.mockReset().mockResolvedValue(undefined);
    api.default.history.source
        .mockReset()
        .mockImplementation(async (_file: string, id: string) => `// ${id}\n`);
    act(closeHistoryPreview);
});

describe('views', () => {
    test('All lists every update on branch rails, saying what changed and who changed it', async () => {
        const container = await show();
        expect(api.default.history.get).toHaveBeenCalledWith(FILE);
        expect(ids(container)).toEqual(['u3', 'u2', 'u1', 'u0']);
        const u2 = rowEl(container, 'u2');
        expect(u2.querySelector('.history-marker-sounding')).not.toBeNull();
        expect(u2.getAttribute('aria-current')).toBe('true');
        expect(u2.textContent).toContain('120 bpm');
        expect(u2.textContent).toContain('bar 10');
        expect(u2.textContent).toContain('Gus');
        expect(
            [...u2.querySelectorAll('.history-row-facets .history-chip')].map(
                (c) => [
                    c.textContent,
                    /ui-badge--(?!outline)\w+/.exec(c.className)?.[0],
                ],
            ),
        ).toEqual([
            ['+pad', 'ui-badge--accent'],
            ['bass: cutoff 800', undefined],
            ['+2 more', undefined],
        ]);
        expect(
            rowEl(container, 'u1').querySelector('.history-row-facets')
                ?.textContent,
        ).toBe('−lead');
        expect(
            rowEl(container, 'u1').querySelector('.history-marker-starred'),
        ).not.toBeNull();
        expect(rowEl(container, 'u0').textContent).toContain('Start');
        // The fork puts u1 on a second lane beside u2's.
        const lanes = ['u2', 'u1', 'u0'].map(
            (id) => rowEl(container, id).querySelector('svg')!.dataset.lane,
        );
        expect(lanes).toEqual(['0', '1', '0']);
    });

    test('Starred lists starred and labelled updates, or only labelled ones', async () => {
        const container = await show();
        chooseView(container, 'Starred');
        expect(ids(container)).toEqual(['u2', 'u1']);
        expect(
            rowEl(container, 'u2').querySelector('.history-chip-label')
                ?.textContent,
        ).toBe('chorus');
        const only = container.querySelector(
            '.history-labelled-only input',
        ) as HTMLInputElement;
        act(() => only.click());
        expect(ids(container)).toEqual(['u2']);
        act(() => only.click());
        expect(ids(container)).toEqual(['u2', 'u1']);
    });

    test('the chosen view is kept for the next time the panel opens', async () => {
        const container = await show();
        chooseView(container, 'Starred');
        unmount();
        const again = await show({ target: '/ws/b.sl' });
        expect(again.querySelector('[aria-selected="true"]')?.textContent).toBe(
            'Starred',
        );
    });
});

test('a long history mounts only the rows near the viewport', async () => {
    const count = 5_000;
    api.default.history.get.mockResolvedValue({
        ...VIEW,
        rows: Array.from({ length: count }, (_, i) =>
            row({
                id: `n${i}`,
                prev: i > 0 ? `n${i - 1}` : null,
                ts: i,
            }),
        ),
    });
    const container = await show();
    const shown = ids(container);
    expect(shown[0]).toBe(`n${count - 1}`);
    expect(shown.length).toBeLessThan(50);
    expect(
        container
            .querySelector('[role="listitem"]')!
            .getAttribute('aria-setsize'),
    ).toBe(String(count));
});

describe('empty states', () => {
    test('no patch open', async () => {
        const container = await show({ target: null });
        expect(
            container.querySelector('.history-empty')?.textContent,
        ).toContain('Open a patch');
        expect(api.default.history.get).not.toHaveBeenCalled();
    });

    test('nothing starred', async () => {
        api.default.history.get.mockResolvedValue({
            rows: [row({ id: 'u0' })],
            sounding: null,
        });
        const container = await show();
        chooseView(container, 'Starred');
        expect(container.textContent).toContain('Nothing starred yet');
    });

    test('a file with no history yet', async () => {
        api.default.history.get.mockResolvedValue(null);
        const container = await show();
        expect(
            container.querySelector('.history-empty')?.textContent,
        ).toContain('No history yet');
    });
});

describe('refetching', () => {
    test("after a write to the shown file's history only", async () => {
        await show();
        expect(api.default.history.get).toHaveBeenCalledTimes(1);
        act(() => api.listeners.change.forEach((l) => l('/ws/other.sl')));
        await flush();
        expect(api.default.history.get).toHaveBeenCalledTimes(1);
        act(() => api.listeners.change.forEach((l) => l(FILE)));
        await flush();
        expect(api.default.history.get).toHaveBeenCalledTimes(2);
    });

    test('after a write named with the other slashes Windows allows', async () => {
        await show({ target: 'C:\\ws/songs/a.sl' });
        act(() =>
            api.listeners.change.forEach((l) => l('C:\\ws\\songs\\a.sl')),
        );
        await flush();
        expect(api.default.history.get).toHaveBeenCalledTimes(2);
    });

    test('a guest refetches when the host writes to the history', async () => {
        await show({ guest: true });
        expect(api.default.history.get).toHaveBeenCalledTimes(1);
        act(() => api.listeners.change.forEach((l) => l(FILE)));
        await flush();
        expect(api.default.history.get).toHaveBeenCalledTimes(2);
    });
});

describe('row menu', () => {
    /** The labels of the native menu last opened, and choosing one. */
    function menu() {
        const options = api.default.showContextMenu.mock.lastCall![0];
        const items =
            options.type === 'editor'
                ? options.items.flatMap((item) =>
                      item?.kind === 'command' ? [item] : [],
                  )
                : [];
        return {
            choose: (label: string) => {
                const { commandId } = items.find((i) => i.label === label)!;
                act(() =>
                    api.listeners.menu.forEach((l) =>
                        l({ command: 'historyRow', commandId }),
                    ),
                );
            },
            labels: items.map(({ label }) => label),
        };
    }

    async function openMenu(id: string, guest = false): Promise<HTMLElement> {
        const container = await show({ guest });
        const button = rowEl(container, id).querySelector(
            '.history-row-menu-button',
        ) as HTMLButtonElement;
        act(() => button.click());
        return container;
    }

    const field = (container: HTMLElement) =>
        container.querySelector('.history-label-field') as HTMLInputElement;

    async function type(container: HTMLElement, name: string) {
        const input = field(container);
        input.value = name;
        act(() => {
            input.dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }),
            );
        });
        await flush();
    }

    test('stars and unstars', async () => {
        await openMenu('u2');
        menu().choose('Star');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'star',
            node: 'u2',
            op: 'set',
        });
        await openMenu('u1');
        menu().choose('Remove star');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'star',
            node: 'u1',
            op: 'del',
        });
    });

    test('adds, renames and removes a label', async () => {
        const container = await openMenu('u2');
        expect(menu().labels).toEqual([
            'Star',
            'Add label…',
            'Rename “chorus”…',
            'Remove “chorus”',
        ]);
        menu().choose('Add label…');
        await type(container, '  drop  ');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'drop',
            node: 'u2',
            op: 'set',
        });
        expect(field(container)).toBeNull();
        menu().choose('Rename “chorus”…');
        expect(field(container).value).toBe('chorus');
        await type(container, 'hook');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'chorus',
            node: 'u2',
            op: 'rename',
            to: 'hook',
        });
        menu().choose('Remove “chorus”');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'chorus',
            node: 'u2',
            op: 'del',
        });
    });

    test('an empty name labels nothing', async () => {
        const container = await openMenu('u2');
        menu().choose('Add label…');
        await type(container, '   ');
        expect(field(container)).toBeNull();
        expect(api.default.history.tag).not.toHaveBeenCalled();
        expect(api.default.history.source).not.toHaveBeenCalled();
    });

    test('Escape in the label field closes it alone, labelling nothing', async () => {
        const closePreview = vi.fn(() => true);
        const unbind = bindPanelCommands({
            'shoreline.closePanel': closePreview,
        });
        const container = await openMenu('u2');
        menu().choose('Add label…');
        field(container).value = 'drop';
        act(() => {
            runSurfaceCommand('shoreline.closePanel', undefined);
        });
        expect(field(container)).toBeNull();
        expect(closePreview).not.toHaveBeenCalled();
        expect(api.default.history.tag).not.toHaveBeenCalled();
        unbind();
    });

    test('a tag refetches the history', async () => {
        await openMenu('u2');
        const before = api.default.history.get.mock.calls.length;
        menu().choose('Star');
        await flush();
        expect(api.default.history.get.mock.calls.length).toBe(before + 1);
    });

    test('a session guest stars too', async () => {
        await openMenu('u2', true);
        menu().choose('Star');
        expect(api.default.history.tag).toHaveBeenCalledOnce();
    });
});

describe('preview', () => {
    test('clicking a row previews its update and marks the row; its menu button does not', async () => {
        const container = await show();
        const menuButton = rowEl(container, 'u2').querySelector(
            '.history-row-menu-button',
        ) as HTMLButtonElement;
        act(() => menuButton.click());
        await flush();
        expect(api.default.history.source).not.toHaveBeenCalled();

        act(() => rowEl(container, 'u1').click());
        await flush();
        expect(api.default.history.source).toHaveBeenCalledWith(FILE, 'u1');
        expect(rowEl(container, 'u1').dataset.previewing).toBe('true');
        expect(rowEl(container, 'u2').dataset.previewing).toBeUndefined();
    });

    test('only the newest of two quick clicks shows', async () => {
        let resolveFirst: (text: string) => void = () => {};
        api.default.history.source
            .mockImplementationOnce(
                () => new Promise<string>((r) => (resolveFirst = r)),
            )
            .mockResolvedValueOnce('// u2\n');
        const container = await show();
        act(() => rowEl(container, 'u1').click());
        act(() => rowEl(container, 'u2').click());
        await flush();
        await act(async () => resolveFirst('// u1\n'));
        expect(rowEl(container, 'u2').dataset.previewing).toBe('true');
        expect(rowEl(container, 'u1').dataset.previewing).toBeUndefined();
    });

    test('Enter on a focused row previews it', async () => {
        const container = await show();
        const first = rowEl(container, 'u0');
        act(() => {
            first.dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }),
            );
        });
        await flush();
        expect(api.default.history.source).toHaveBeenCalledWith(FILE, 'u0');
    });
});
