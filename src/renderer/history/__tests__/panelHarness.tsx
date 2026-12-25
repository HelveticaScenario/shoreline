import { act } from 'react';
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { mount } from '../../__tests__/mount';
import { HistoryPanel } from '../HistoryPanel';
import { closeHistoryPreview } from '../historyPreviewStore';
import { history, showContextMenu } from './fakeHistoryApi';

export const FILE = '/ws/song.sl';

export const row = (over: Partial<HistoryRow> & Pick<HistoryRow, 'id'>) =>
    ({
        facets: [],
        labels: [],
        prev: null,
        starred: false,
        ts: 0,
        ...over,
    }) satisfies HistoryRow;

/** A first update that `u1`, starred, and `u2`, labelled, both follow; `u3` follows `u2`. */
export const VIEW: HistoryView = {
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

export const flush = () => act(async () => {});

export async function show(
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

export const ids = (container: HTMLElement) =>
    [...container.querySelectorAll('.history-row')].map(
        (r) => (r as HTMLElement).dataset.id,
    );
export const rowEl = (container: HTMLElement, id: string) =>
    container.querySelector(`.history-row[data-id="${id}"]`) as HTMLElement;
/** What a press anywhere on the row of update `id` reaches. */
export const openButton = (container: HTMLElement, id: string) =>
    rowEl(container, id).querySelector(
        '.history-row-open',
    ) as HTMLButtonElement;
export const alertText = (container: HTMLElement) =>
    container.querySelector('[role="alert"]')?.textContent;
/**
 * Sets each test of a file up with a panel that reads `VIEW`. The file mocks
 * `electronAPI` with `fakeHistoryApi`.
 */
export function setUpPanel(): void {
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
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(
            600,
        );
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(
            40,
        );
    });
    afterAll(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    beforeEach(() => {
        showContextMenu.mockReset().mockResolvedValue(undefined);
        window.localStorage.clear();
        history.get.mockReset().mockResolvedValue(VIEW);
        history.tag.mockReset().mockResolvedValue(undefined);
        history.source
            .mockReset()
            .mockImplementation(async (_file, id) => `// ${id}\n`);
        act(closeHistoryPreview);
    });
}
