// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { act } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { mount } from '../../__tests__/mount';

const api = vi.hoisted(() => ({
    history: {
        get: vi.fn(),
        onChange: () => () => {},
        source: vi.fn(),
        tag: vi.fn(),
    },
}));
vi.mock('../../electronAPI', () => ({ default: api }));
vi.mock('../HistoryPanel.css', () => ({}));
vi.mock('../ScenePads.css', () => ({}));
vi.mock('../../audition/AuditionChip.css', () => ({}));

import { registerAuditionHandlers } from '../../audition/auditionActions';
import {
    type AuditionState,
    auditionStore,
    IDLE_AUDITION,
} from '../../audition/auditionState';
import { HistoryPanel } from '../HistoryPanel';

const FILE = '/ws/song.sl';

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

/** Scenes on two updates, a played save and a stash that never played. */
const VIEW: HistoryView = {
    head: 'u2',
    rows: [
        row({ id: 'u1', kind: 'update', scenes: ['10 outro'], ts: 1 }),
        row({ id: 'u2', kind: 'update', scenes: ['2 drop'], ts: 2 }),
        row({
            id: 's1',
            kind: 'save',
            scenes: ['1 intro'],
            ts: 3,
            update: 'u0',
        }),
        row({ id: 'stash', kind: 'save', scenes: ['3 sketch'], stash: true }),
    ],
    saveHead: 'stash',
    sounding: 'u2',
};

const handlers = { audition: vi.fn(), back: vi.fn() };
registerAuditionHandlers(handlers);

async function show(): Promise<HTMLElement> {
    const container = mount(
        <HistoryPanel
            target={{ filePath: FILE, kind: 'file' }}
            guest={false}
        />,
    );
    await act(async () => {});
    return container;
}

const pads = (container: HTMLElement) =>
    [...container.querySelectorAll('.scene-pad')] as HTMLButtonElement[];
const pad = (container: HTMLElement, name: string) =>
    pads(container).find((p) => p.textContent?.includes(name))!;
const plays = (state: Partial<AuditionState>) =>
    act(() => auditionStore.set({ ...IDLE_AUDITION, ...state }));
const press = (target: Element, code: string, shiftKey = false) =>
    act(() => {
        target.dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, code, shiftKey }),
        );
    });

beforeEach(() => {
    api.history.get.mockReset().mockResolvedValue(VIEW);
    handlers.audition.mockClear();
    handlers.back.mockClear();
    auditionStore.set(IDLE_AUDITION);
});

describe('scene pads', () => {
    test('list Buffer, then every scene by name with numbers in order', async () => {
        const container = await show();
        expect(pads(container).map((p) => p.textContent)).toEqual([
            '0Buffer',
            '11 intro',
            '22 drop',
            '33 sketch',
            '410 outro',
        ]);
    });

    test('a scene on a save that never played is disabled', async () => {
        const container = await show();
        expect(pad(container, 'sketch').disabled).toBe(true);
        expect(pad(container, 'intro').disabled).toBe(false);
    });

    test('no strip without scenes', async () => {
        api.history.get.mockResolvedValue({
            ...VIEW,
            rows: [row({ id: 'u1', kind: 'update' })],
        });
        const container = await show();
        expect(pads(container)).toEqual([]);
    });

    test('a click plays the scene at the next bar, Shift at the next beat; a save plays its update', async () => {
        const container = await show();
        act(() => pad(container, 'drop').click());
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: '2 drop', nodeId: 'u2' },
            'NextBar',
        );
        act(() => {
            pad(container, 'intro').dispatchEvent(
                new MouseEvent('click', { bubbles: true, shiftKey: true }),
            );
        });
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: '1 intro', nodeId: 'u0' },
            'NextBeat',
        );
        act(() => pad(container, 'Buffer').click());
        expect(handlers.back).toHaveBeenLastCalledWith('NextBar');
    });

    test('the sounding pad is lit and a queued one pulses until it lands', async () => {
        const container = await show();
        const drop = { label: '2 drop', nodeId: 'u2' };
        plays({ sounding: 'buffer' });
        expect(pad(container, 'Buffer').dataset.lit).toBe('true');
        plays({ queued: drop, sounding: 'buffer' });
        expect(pad(container, 'drop').dataset.queued).toBe('true');
        expect(pad(container, 'drop').dataset.lit).toBeUndefined();
        plays({ sounding: drop });
        expect(pad(container, 'drop').dataset.lit).toBe('true');
        expect(pad(container, 'drop').dataset.queued).toBeUndefined();
        expect(pad(container, 'Buffer').dataset.lit).toBeUndefined();
        plays({ queued: 'buffer', sounding: drop });
        expect(pad(container, 'Buffer').dataset.queued).toBe('true');
    });

    test('the queued ring holds still under reduced motion', () => {
        const css = readFileSync(
            path.resolve(import.meta.dirname, '../ScenePads.css'),
            'utf8',
        );
        const reduced = css.slice(css.indexOf('prefers-reduced-motion'));
        expect(reduced).toContain('.scene-pad[data-queued]');
        expect(reduced).toContain('animation: none');
    });
});

describe('digit keys in the panel', () => {
    test('1–9 launch scene pads in order and 0 the Buffer pad, Shift at the next beat', async () => {
        const container = await show();
        const focus = container.querySelector('.history-row')!;
        press(focus, 'Digit2');
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: '2 drop', nodeId: 'u2' },
            'NextBar',
        );
        press(focus, 'Digit4', true);
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: '10 outro', nodeId: 'u1' },
            'NextBeat',
        );
        press(focus, 'Digit0');
        expect(handlers.back).toHaveBeenLastCalledWith('NextBar');
    });

    test('work once a click on the panel’s empty space focuses it', async () => {
        const container = await show();
        const panel = container.querySelector('.history-panel') as HTMLElement;
        expect(panel.tabIndex).toBe(-1);
        act(() => panel.focus());
        expect(document.activeElement).toBe(panel);
        press(panel, 'Digit1');
        expect(handlers.audition).toHaveBeenLastCalledWith(
            { filePath: FILE, label: '1 intro', nodeId: 'u0' },
            'NextBar',
        );
    });

    test('launch no disabled or missing pad', async () => {
        const container = await show();
        const focus = container.querySelector('.history-row')!;
        press(focus, 'Digit3');
        press(focus, 'Digit7');
        expect(handlers.audition).not.toHaveBeenCalled();
    });

    test('stay in a text field', async () => {
        const container = await show();
        const tabs = [...container.querySelectorAll('[role="tab"]')];
        act(() =>
            (
                tabs.find((t) => t.textContent === 'All Updates') as HTMLElement
            ).click(),
        );
        act(() =>
            (
                container.querySelector(
                    '.history-row-menu-button',
                ) as HTMLButtonElement
            ).click(),
        );
        const addLabel = [
            ...container.querySelectorAll('[role="menuitem"]'),
        ].find((b) => b.textContent === 'Add label…') as HTMLButtonElement;
        act(() => addLabel.click());
        const input = container.querySelector(
            '.history-row-menu-form input',
        ) as HTMLInputElement;
        press(input, 'Digit1');
        press(input, 'Digit0');
        expect(handlers.audition).not.toHaveBeenCalled();
        expect(handlers.back).not.toHaveBeenCalled();
    });

    test('a scene pad or a History row drags its scene, else its node, into a song script', async () => {
        api.history.get.mockResolvedValue({
            ...VIEW,
            rows: [...VIEW.rows, row({ id: 'u9', kind: 'update', ts: 9 })],
        });
        const container = await show();
        const dragged = (target: Element) => {
            const data = new Map<string, string>();
            const event = Object.assign(
                new Event('dragstart', { bubbles: true, cancelable: true }),
                {
                    dataTransfer: {
                        effectAllowed: 'all',
                        setData: (type: string, value: string) =>
                            data.set(type, value),
                    },
                },
            );
            act(() => void target.dispatchEvent(event));
            return data.get('application/x-shoreline-cue');
        };
        expect(pad(container, 'drop').draggable).toBe(true);
        expect(pad(container, 'Buffer').draggable).toBe(false);
        expect(dragged(pad(container, 'drop'))).toBe('2 drop');
        const rowOf = (id: string) =>
            container.querySelector(`.history-row[data-id="${id}"]`)!;
        expect(dragged(rowOf('u1'))).toBe('10 outro');
        expect(dragged(rowOf('u9'))).toBe('u9');
    });
});
