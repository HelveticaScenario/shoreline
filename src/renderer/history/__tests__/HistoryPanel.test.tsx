// @vitest-environment jsdom

import { act } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { mount, unmount } from '../../__tests__/mount';

const api = vi.hoisted(() => {
    const listeners = {
        change: new Set<(filePath: string) => void>(),
    };
    const subscribe =
        <T,>(set: Set<T>) =>
        (callback: T) => {
            set.add(callback);
            return () => set.delete(callback);
        };
    return {
        default: {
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

import { registerAuditionHandlers } from '../../audition/auditionActions';
import { HistoryPanel } from '../HistoryPanel';
import { closeHistoryPreview } from '../historyPreviewStore';
import type { HistoryTarget } from '../useHistory';

const FILE = '/ws/song.sl';
const target: HistoryTarget = { filePath: FILE, kind: 'file' };

const row = (over: Partial<HistoryRow> & Pick<HistoryRow, 'id' | 'kind'>) =>
    ({
        facets: [],
        labels: [],
        parents: [],
        scenes: [],
        starred: false,
        ts: 0,
        ...over,
    }) satisfies HistoryRow;

/** A root, a fork of two updates, two saves and a stash. */
const VIEW: HistoryView = {
    head: 'u2',
    rows: [
        row({ id: 'stash', kind: 'save', parents: ['s2'], stash: true, ts: 6 }),
        row({ id: 's2', kind: 'save', parents: ['s1'], ts: 5, update: 'u2' }),
        row({
            bar: 9,
            bpm: 120,
            by: 'Ada',
            facets: ['+pad', 'bass: cutoff 800', '+2 more'],
            id: 'u2',
            kind: 'update',
            labels: ['chorus'],
            parents: ['u0'],
            ts: 4,
        }),
        row({
            facets: ['−lead'],
            id: 'u1',
            kind: 'update',
            parents: ['u0'],
            scenes: ['intro'],
            starred: true,
            ts: 3,
        }),
        row({ id: 's1', kind: 'save', parents: [], ts: 2 }),
        row({ id: 'u0', kind: 'update', parents: [], ts: 1 }),
    ],
    saveHead: 'stash',
    sounding: 'u2',
};

const flush = () => act(async () => {});

async function show(
    props: { target?: HistoryTarget; guest?: boolean } = {},
): Promise<HTMLElement> {
    const container = mount(
        <HistoryPanel
            target={props.target ?? target}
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

beforeEach(() => {
    window.localStorage.clear();
    api.default.history.get.mockReset().mockResolvedValue(VIEW);
    api.default.history.tag.mockReset().mockResolvedValue(undefined);
    api.default.history.source
        .mockReset()
        .mockImplementation(async (_file: string, id: string) => `// ${id}\n`);
    act(closeHistoryPreview);
});

describe('views', () => {
    test('Saves lists the save spine, saves and stashes marked in sky', async () => {
        const container = await show();
        expect(api.default.history.get).toHaveBeenCalledWith(FILE);
        expect(ids(container)).toEqual(['stash', 's2', 's1']);
        expect(
            rowEl(container, 'stash').querySelector('.history-marker-stash'),
        ).not.toBeNull();
        expect(
            rowEl(container, 's1').querySelector('.history-marker-save'),
        ).not.toBeNull();
        expect(rowEl(container, 'stash').textContent).toContain(
            'Unsaved edits',
        );
        // A save of the sounding update's text plays now.
        expect(rowEl(container, 's2').getAttribute('aria-current')).toBe(
            'true',
        );
        expect(
            rowEl(container, 's1').querySelector('.history-marker-sounding'),
        ).toBeNull();
    });

    test('All Updates lists updates on branch rails with their facets', async () => {
        const container = await show();
        chooseView(container, 'All Updates');
        expect(ids(container)).toEqual(['u2', 'u1', 'u0']);
        const u2 = rowEl(container, 'u2');
        expect(u2.querySelector('.history-marker-update')).not.toBeNull();
        expect(u2.querySelector('.history-marker-sounding')).not.toBeNull();
        expect(u2.textContent).toContain('120 bpm');
        expect(u2.textContent).toContain('bar 9');
        expect(u2.textContent).toContain('Ada');
        expect(
            [...u2.querySelectorAll('.history-row-facets .history-chip')].map(
                (c) => [c.textContent, c.className.split('history-facet-')[1]],
            ),
        ).toEqual([
            ['+pad', 'added'],
            ['bass: cutoff 800', 'changed'],
            ['+2 more', 'more'],
        ]);
        expect(
            rowEl(container, 'u1').querySelector('.history-row-facets')
                ?.textContent,
        ).toBe('−lead');
        expect(rowEl(container, 'u0').textContent).toContain('Start');
        // The fork puts u1 on a second lane beside u2's.
        const lanes = ['u2', 'u1', 'u0'].map(
            (id) => rowEl(container, id).querySelector('svg')!.dataset.lane,
        );
        expect(lanes).toEqual(['0', '1', '0']);
    });

    test('Tagged lists starred, labelled and scene nodes without rails', async () => {
        const container = await show();
        chooseView(container, 'Tagged');
        expect(ids(container)).toEqual(['u2', 'u1']);
        expect(container.querySelectorAll('.history-rails line')).toHaveLength(
            0,
        );
        const u1 = rowEl(container, 'u1');
        expect(u1.querySelector('.history-row-star')).not.toBeNull();
        expect(u1.querySelector('.history-chip-scene')?.textContent).toBe(
            'intro',
        );
        expect(
            rowEl(container, 'u2').querySelector('.history-chip-label')
                ?.textContent,
        ).toBe('chorus');
    });

    test('the chosen view is kept for the next time the panel opens', async () => {
        const container = await show();
        chooseView(container, 'All Updates');
        unmount();
        const again = await show({
            target: { filePath: '/ws/b.sl', kind: 'file' },
        });
        expect(again.querySelector('[aria-selected="true"]')?.textContent).toBe(
            'All Updates',
        );
    });
});

describe('empty states', () => {
    test.each([
        [{ kind: 'untitled' } as const, 'first saved'],
        [{ kind: 'outside' } as const, 'workspace folder'],
        [{ kind: 'none' } as const, 'Open a patch'],
    ])('%o', async (t, text) => {
        const container = await show({ target: t });
        expect(
            container.querySelector('.history-empty')?.textContent,
        ).toContain(text);
        expect(api.default.history.get).not.toHaveBeenCalled();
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

    test('a guest refetches when the host writes to the history', async () => {
        await show({ guest: true });
        expect(api.default.history.get).toHaveBeenCalledTimes(1);
        act(() => api.listeners.change.forEach((l) => l(FILE)));
        await flush();
        expect(api.default.history.get).toHaveBeenCalledTimes(2);
    });
});

describe('tag menu', () => {
    async function openMenu(id: string): Promise<HTMLElement> {
        const container = await show();
        chooseView(container, 'All Updates');
        const button = rowEl(container, id).querySelector(
            '.history-row-menu-button',
        ) as HTMLButtonElement;
        act(() => button.click());
        return container;
    }

    const item = (container: HTMLElement, label: string) =>
        [...container.querySelectorAll('[role="menuitem"]')].find(
            (b) => b.textContent === label,
        ) as HTMLButtonElement;

    async function enterName(container: HTMLElement, name: string) {
        const input = container.querySelector(
            '.history-row-menu-form input',
        ) as HTMLInputElement;
        input.value = name;
        act(() => input.form!.requestSubmit());
        await flush();
    }

    test('stars and unstars', async () => {
        let container = await openMenu('u2');
        act(() => item(container, 'Star').click());
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'star',
            node: 'u2',
            op: 'set',
        });
        container = await openMenu('u1');
        act(() => item(container, 'Remove star').click());
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'star',
            node: 'u1',
            op: 'del',
        });
    });

    test('adds, renames and removes a label', async () => {
        let container = await openMenu('u2');
        act(() => item(container, 'Add label…').click());
        await enterName(container, '  drop  ');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'drop',
            node: 'u2',
            op: 'set',
        });
        container = await openMenu('u2');
        act(() => item(container, 'Rename “chorus”…').click());
        await enterName(container, 'hook');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'chorus',
            node: 'u2',
            op: 'rename',
            to: 'hook',
        });
        container = await openMenu('u2');
        act(() => item(container, 'Remove “chorus”').click());
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'chorus',
            node: 'u2',
            op: 'del',
        });
    });

    test('names a scene and removes one', async () => {
        let container = await openMenu('u2');
        act(() => item(container, 'Name as scene…').click());
        await enterName(container, 'drop');
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'scene',
            name: 'drop',
            node: 'u2',
            op: 'set',
        });
        container = await openMenu('u1');
        act(() => item(container, 'Remove scene “intro”').click());
        expect(api.default.history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'scene',
            name: 'intro',
            op: 'del',
        });
    });

    test('an empty name tags nothing, and a tag refetches the history', async () => {
        const container = await openMenu('u2');
        act(() => item(container, 'Add label…').click());
        await enterName(container, '   ');
        expect(api.default.history.tag).not.toHaveBeenCalled();
        expect(container.querySelector('[role="menu"]')).toBeNull();
        const before = api.default.history.get.mock.calls.length;
        await openMenu('u2');
        act(() => item(document.body, 'Star').click());
        await flush();
        expect(api.default.history.get.mock.calls.length).toBe(before + 1);
    });

    test('a guest sees no tag menu', async () => {
        const container = await show({ guest: true });
        chooseView(container, 'All Updates');
        expect(container.querySelector('.history-row-menu-button')).toBeNull();
        chooseView(container, 'Tagged');
        expect(ids(container)).toEqual(['u2', 'u1']);
        expect(container.querySelector('.history-row-menu-button')).toBeNull();
    });
});

describe('preview', () => {
    test("clicking a row previews its node and marks the row; the tag menu's clicks do not", async () => {
        const container = await show();
        const menuButton = rowEl(container, 's2').querySelector(
            '.history-row-menu-button',
        ) as HTMLButtonElement;
        act(() => menuButton.click());
        await flush();
        expect(api.default.history.source).not.toHaveBeenCalled();

        act(() => rowEl(container, 's1').click());
        await flush();
        expect(api.default.history.source).toHaveBeenCalledWith(FILE, 's1');
        expect(rowEl(container, 's1').dataset.previewing).toBe('true');
        expect(rowEl(container, 's2').dataset.previewing).toBeUndefined();
    });

    test('only the newest of two quick clicks shows', async () => {
        let resolveFirst: (text: string) => void = () => {};
        api.default.history.source
            .mockImplementationOnce(
                () => new Promise<string>((r) => (resolveFirst = r)),
            )
            .mockResolvedValueOnce('// s2\n');
        const container = await show();
        act(() => rowEl(container, 's1').click());
        act(() => rowEl(container, 's2').click());
        await flush();
        await act(async () => resolveFirst('// s1\n'));
        expect(rowEl(container, 's2').dataset.previewing).toBe('true');
        expect(rowEl(container, 's1').dataset.previewing).toBeUndefined();
    });

    test('Enter on a focused row previews it', async () => {
        const container = await show();
        const stash = rowEl(container, 'stash');
        act(() => {
            stash.dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }),
            );
        });
        await flush();
        expect(api.default.history.source).toHaveBeenCalledWith(FILE, 'stash');
    });
});

describe('play buttons', () => {
    const handlers = { audition: vi.fn(), back: vi.fn() };
    const playButton = (container: HTMLElement, id: string) =>
        rowEl(container, id).querySelector(
            '.history-audition',
        ) as HTMLButtonElement | null;

    test('sit on updates and on saves that played, for guests too', async () => {
        for (const guest of [false, true]) {
            const container = await show({ guest });
            chooseView(container, 'Saves');
            expect(playButton(container, 's2')).not.toBeNull();
            expect(playButton(container, 's1')).toBeNull();
            expect(playButton(container, 'stash')).toBeNull();
            chooseView(container, 'All Updates');
            expect(playButton(container, 'u2')).not.toBeNull();
            unmount();
        }
    });

    test('play the node under its scene at the next bar, Shift at the next beat, without previewing it', async () => {
        const unregister = registerAuditionHandlers(handlers);
        const container = await show();
        chooseView(container, 'All Updates');
        act(() => playButton(container, 'u1')!.click());
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: 'intro', nodeId: 'u1' },
            'NextBar',
        );
        chooseView(container, 'Saves');
        act(() => {
            playButton(container, 's2')!.dispatchEvent(
                new MouseEvent('click', { bubbles: true, shiftKey: true }),
            );
        });
        expect(handlers.audition).toHaveBeenLastCalledWith(
            expect.objectContaining({ filePath: FILE, nodeId: 'u2' }),
            'NextBeat',
        );
        await flush();
        expect(api.default.history.source).not.toHaveBeenCalled();
        unregister();
    });
});
