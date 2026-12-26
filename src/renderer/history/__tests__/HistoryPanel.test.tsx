// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, test, vi } from 'vitest';
import type { HistoryView } from '../../../shared/historyTypes';
import { unmount } from '../../__tests__/mount';
import { history, sendChange } from './fakeHistoryApi';
import {
    alertText,
    FILE,
    flush,
    ids,
    openButton,
    row,
    rowEl,
    setUpPanel,
    show,
    VIEW,
} from './panelHarness';

vi.mock('../../electronAPI', () => import('./fakeHistoryApi'));

setUpPanel();

function chooseView(container: HTMLElement, label: string): void {
    const tab = [...container.querySelectorAll('[role="tab"]')].find(
        (t) => t.textContent === label,
    ) as HTMLButtonElement;
    act(() => tab.click());
}

/** An answer to give later. */
function later<T>() {
    let give: (value: T) => void = () => {};
    const promise = new Promise<T>((resolve) => {
        give = resolve;
    });
    return { give, promise };
}

describe('views', () => {
    test('All lists every update on branch rails, saying what changed and who changed it', async () => {
        const container = await show();
        expect(history.get).toHaveBeenCalledWith(FILE);
        expect(ids(container)).toEqual(['u3', 'u2', 'u1', 'u0']);
        const u2 = rowEl(container, 'u2');
        expect(u2.querySelector('.history-marker-sounding')).not.toBeNull();
        expect(openButton(container, 'u2').getAttribute('aria-current')).toBe(
            'true',
        );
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
    history.get.mockResolvedValue({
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
        expect(history.get).not.toHaveBeenCalled();
    });

    test('nothing starred', async () => {
        history.get.mockResolvedValue({
            rows: [row({ id: 'u0' })],
            sounding: null,
        });
        const container = await show();
        chooseView(container, 'Starred');
        expect(container.textContent).toContain('Nothing starred yet');
    });

    test('a file with no history yet', async () => {
        history.get.mockResolvedValue(null);
        const container = await show();
        expect(
            container.querySelector('.history-empty')?.textContent,
        ).toContain('No history yet');
    });
});

describe('a history that cannot be read', () => {
    test('says so, apart from an empty one, and reads again when asked', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        history.get.mockRejectedValue(new Error('timed out'));
        const container = await show();
        expect(alertText(container)).toContain("Couldn't read");
        expect(container.querySelector('.history-empty')).toBeNull();

        history.get.mockResolvedValue(VIEW);
        const again = container.querySelector(
            '[role="alert"] button',
        ) as HTMLButtonElement;
        act(() => again.click());
        await flush();
        expect(alertText(container)).toBeUndefined();
        expect(ids(container)).toHaveLength(4);
        error.mockRestore();
    });

    test('an answer from before it was asked again changes nothing', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        history.get.mockRejectedValueOnce(new Error('timed out'));
        const container = await show();
        const late = later<HistoryView | null>();
        history.get.mockReturnValueOnce(late.promise);
        act(() => sendChange(FILE));
        const again = container.querySelector(
            '[role="alert"] button',
        ) as HTMLButtonElement;
        act(() => again.click());
        await flush();
        await act(async () => late.give(null));
        expect(ids(container)).toHaveLength(4);
        error.mockRestore();
    });

    test('keeps the rows read last', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const container = await show();
        history.get.mockRejectedValue(new Error('timed out'));
        act(() => sendChange(FILE));
        await flush();
        expect(alertText(container)).toContain("Couldn't read");
        expect(ids(container)).toHaveLength(4);
        error.mockRestore();
    });

    test('one update of no real time leaves the others readable', async () => {
        history.get.mockResolvedValue({
            rows: [row({ id: 'u0', ts: 1 }), row({ id: 'u1', ts: 1e300 })],
            sounding: null,
        });
        const container = await show();
        expect(ids(container)).toEqual(['u1', 'u0']);
        expect(rowEl(container, 'u1').textContent).toContain('Unknown time');
    });
});

test('many branches crowd together rather than take the room of the text', async () => {
    const count = 30;
    history.get.mockResolvedValue({
        rows: [
            row({ id: 'root' }),
            ...Array.from({ length: count }, (_, i) =>
                row({ id: `b${i}`, prev: 'root', ts: i + 1 }),
            ),
        ],
        sounding: null,
    });
    const container = await show();
    const places = [...container.querySelectorAll('svg.history-rails')].map(
        (rails) => {
            expect((rails as SVGElement).style.maxWidth).toBe('30%');
            const at = rails.querySelector('circle')!.getAttribute('cx')!;
            expect(at).toMatch(/%$/);
            return parseFloat(at);
        },
    );
    expect(Math.max(...places)).toBeLessThan(100);
    expect(new Set(places).size).toBe(places.length);
});

describe('refetching', () => {
    test("after a write to the shown file's history only", async () => {
        await show();
        expect(history.get).toHaveBeenCalledTimes(1);
        act(() => sendChange('/ws/other.sl'));
        await flush();
        expect(history.get).toHaveBeenCalledTimes(1);
        act(() => sendChange(FILE));
        await flush();
        expect(history.get).toHaveBeenCalledTimes(2);
    });

    test('after a write named with the other slashes Windows allows', async () => {
        await show({ target: 'C:\\ws/songs/a.sl' });
        act(() => sendChange('C:\\ws\\songs\\a.sl'));
        await flush();
        expect(history.get).toHaveBeenCalledTimes(2);
    });

    test('changes that come faster than the answers still show, one read at a time', async () => {
        const [first, second] = [later<HistoryView>(), later<HistoryView>()];
        history.get
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);
        const container = await show();
        act(() => sendChange(FILE));
        act(() => sendChange(FILE));
        expect(history.get).toHaveBeenCalledTimes(1);
        await act(async () =>
            first.give({ rows: [row({ id: 'u0' })], sounding: null }),
        );
        expect(ids(container)).toEqual(['u0']);
        await act(async () => second.give(VIEW));
        expect(ids(container)).toHaveLength(4);
        expect(history.get).toHaveBeenCalledTimes(2);
    });

    test('reads nothing more once the panel closed', async () => {
        const late = later<HistoryView>();
        history.get.mockReturnValueOnce(late.promise);
        await show();
        act(() => sendChange(FILE));
        unmount();
        await act(async () => late.give(VIEW));
        expect(history.get).toHaveBeenCalledTimes(1);
    });

    test('never shows one patch the history of another', async () => {
        const late = later<HistoryView>();
        history.get.mockReturnValueOnce(late.promise);
        await show();
        history.get.mockResolvedValueOnce(null);
        const container = await show({ target: '/ws/b.sl' });
        await act(async () => late.give(VIEW));
        expect(container.textContent).toContain('No history yet');
    });

    test("a guest's own rows give way to the host's as it joins, though the buffers share an id", async () => {
        const container = await show({ target: 'untitled-1' });
        expect(ids(container)).toHaveLength(4);
        const host = later<HistoryView>();
        history.get.mockReturnValueOnce(host.promise);
        await show({ guest: true, target: 'untitled-1' });
        expect(ids(container)).toEqual([]);
        await act(async () =>
            host.give({ rows: [row({ id: 'h0' })], sounding: null }),
        );
        expect(ids(container)).toEqual(['h0']);
    });

    test('a guest refetches when the host writes to the history', async () => {
        await show({ guest: true });
        expect(history.get).toHaveBeenCalledTimes(1);
        act(() => sendChange(FILE));
        await flush();
        expect(history.get).toHaveBeenCalledTimes(2);
    });
});
