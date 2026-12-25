// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { unmount } from '../../__tests__/mount';
import { history, sendChange } from './fakeHistoryApi';
import {
    FILE,
    flush,
    ids,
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

describe('views', () => {
    test('All lists every update on branch rails, saying what changed and who changed it', async () => {
        const container = await show();
        expect(history.get).toHaveBeenCalledWith(FILE);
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

    test('a guest refetches when the host writes to the history', async () => {
        await show({ guest: true });
        expect(history.get).toHaveBeenCalledTimes(1);
        act(() => sendChange(FILE));
        await flush();
        expect(history.get).toHaveBeenCalledTimes(2);
    });
});
