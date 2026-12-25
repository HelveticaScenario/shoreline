// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, test, vi } from 'vitest';
import {
    bindPanelCommands,
    runSurfaceCommand,
} from '../../keybindings/surfaceCommands';
import { history, sendMenuAction, showContextMenu } from './fakeHistoryApi';
import {
    alertText,
    FILE,
    flush,
    openButton,
    row,
    rowEl,
    setUpPanel,
    show,
} from './panelHarness';

vi.mock('../../electronAPI', () => import('./fakeHistoryApi'));

setUpPanel();

/** Presses `key` where the focus is. */
const press = (key: string) =>
    act(() => {
        document.activeElement!.dispatchEvent(
            new KeyboardEvent('keydown', {
                bubbles: true,
                cancelable: true,
                key,
            }),
        );
    });

describe('row menu', () => {
    /** The labels of the native menu last opened, and choosing one. */
    function menu() {
        const options = showContextMenu.mock.lastCall![0];
        const items =
            options.type === 'editor'
                ? options.items.flatMap((item) =>
                      item?.kind === 'command' ? [item] : [],
                  )
                : [];
        return {
            choose: (label: string) => {
                const { commandId } = items.find((i) => i.label === label)!;
                act(() => sendMenuAction({ command: 'historyRow', commandId }));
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
        expect(history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'star',
            node: 'u2',
            op: 'set',
        });
        await openMenu('u1');
        menu().choose('Remove star');
        expect(history.tag).toHaveBeenLastCalledWith(FILE, {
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
        expect(history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'drop',
            node: 'u2',
            op: 'set',
        });
        expect(field(container)).toBeNull();
        menu().choose('Rename “chorus”…');
        expect(field(container).value).toBe('chorus');
        await type(container, 'hook');
        expect(history.tag).toHaveBeenLastCalledWith(FILE, {
            kind: 'label',
            name: 'chorus',
            node: 'u2',
            op: 'rename',
            to: 'hook',
        });
        menu().choose('Remove “chorus”');
        expect(history.tag).toHaveBeenLastCalledWith(FILE, {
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
        expect(history.tag).not.toHaveBeenCalled();
        expect(history.source).not.toHaveBeenCalled();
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
        expect(history.tag).not.toHaveBeenCalled();
        unbind();
    });

    test('the field gives the focus back to its row', async () => {
        const container = await openMenu('u2');
        menu().choose('Add label…');
        expect(document.activeElement).toBe(field(container));
        await type(container, 'drop');
        expect(document.activeElement).toBe(openButton(container, 'u2'));

        menu().choose('Rename “chorus”…');
        act(() => {
            runSurfaceCommand('shoreline.closePanel', undefined);
        });
        expect(field(container)).toBeNull();
        expect(document.activeElement).toBe(openButton(container, 'u2'));
    });

    test('the keys that move through the rows stay in the field', async () => {
        const container = await openMenu('u2');
        menu().choose('Rename “chorus”…');
        for (const key of ['Home', 'End', 'ArrowUp', 'ArrowDown']) {
            press(key);
            expect(field(container)).not.toBeNull();
            expect(document.activeElement).toBe(field(container));
        }
    });

    test('says so when a star or label could not be changed', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        history.tag.mockRejectedValueOnce(new Error('timed out'));
        const container = await openMenu('u2');
        menu().choose('Star');
        await flush();
        expect(alertText(container)).toContain("Couldn't change");
        menu().choose('Star');
        await flush();
        expect(alertText(container)).toBeUndefined();
        error.mockRestore();
    });

    test('a session guest stars too', async () => {
        await openMenu('u2', true);
        menu().choose('Star');
        expect(history.tag).toHaveBeenCalledOnce();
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
        expect(history.source).not.toHaveBeenCalled();

        act(() => openButton(container, 'u1').click());
        await flush();
        expect(history.source).toHaveBeenCalledWith(FILE, 'u1');
        expect(rowEl(container, 'u1').dataset.previewing).toBe('true');
        expect(rowEl(container, 'u2').dataset.previewing).toBeUndefined();
    });

    test('only the newest of two quick clicks shows', async () => {
        let resolveFirst: (text: string) => void = () => {};
        history.source
            .mockImplementationOnce(
                () => new Promise<string>((r) => (resolveFirst = r)),
            )
            .mockResolvedValueOnce('// u2\n');
        const container = await show();
        act(() => openButton(container, 'u1').click());
        act(() => openButton(container, 'u2').click());
        await flush();
        await act(async () => resolveFirst('// u1\n'));
        expect(rowEl(container, 'u2').dataset.previewing).toBe('true');
        expect(rowEl(container, 'u1').dataset.previewing).toBeUndefined();
    });

    test('a failure to open an update says nothing once another shows', async () => {
        let failFirst: (error: Error) => void = () => {};
        history.source.mockImplementationOnce(
            () => new Promise<string>((_, reject) => (failFirst = reject)),
        );
        const container = await show();
        act(() => openButton(container, 'u1').click());
        act(() => openButton(container, 'u2').click());
        await flush();
        await act(async () => failFirst(new Error('timed out')));
        expect(rowEl(container, 'u2').dataset.previewing).toBe('true');
        expect(alertText(container)).toBeUndefined();
    });

    test('says so when the update cannot be opened', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        history.source.mockResolvedValueOnce(null);
        const container = await show();
        act(() => openButton(container, 'u1').click());
        await flush();
        expect(alertText(container)).toContain("Couldn't open");
        expect(rowEl(container, 'u1').dataset.previewing).toBeUndefined();

        act(() => openButton(container, 'u1').click());
        await flush();
        expect(alertText(container)).toBeUndefined();
        expect(rowEl(container, 'u1').dataset.previewing).toBe('true');
        error.mockRestore();
    });
});

describe('keyboard', () => {
    const focusedRow = () =>
        document.activeElement!.closest<HTMLElement>('.history-row')?.dataset
            .id;

    test('Tab stops at one row, whose name says what it is', async () => {
        const container = await show();
        const stops = () =>
            [...container.querySelectorAll<HTMLElement>('.history-rows button')]
                .filter(({ tabIndex }) => tabIndex === 0)
                .map((b) => b.closest<HTMLElement>('.history-row')?.dataset.id);
        expect(stops()).toEqual(['u3', 'u3']);
        act(() => openButton(container, 'u2').focus());
        expect(stops()).toEqual(['u2', 'u2']);
        expect(openButton(container, 'u2').getAttribute('aria-label')).toMatch(
            /, chorus, \+pad, bass: cutoff 800, \+2 more$/,
        );
    });

    test('the arrow keys, Home and End move through a list far longer than is mounted', async () => {
        const count = 5_000;
        history.get.mockResolvedValue({
            rows: Array.from({ length: count }, (_, i) =>
                row({ id: `n${i}`, ts: i }),
            ),
            sounding: null,
        });
        const container = await show();
        act(() => openButton(container, `n${count - 1}`).focus());
        press('ArrowUp');
        expect(focusedRow()).toBe(`n${count - 1}`);
        press('ArrowDown');
        press('ArrowDown');
        expect(focusedRow()).toBe(`n${count - 3}`);
        press('End');
        expect(focusedRow()).toBe('n0');
        press('ArrowDown');
        expect(focusedRow()).toBe('n0');
        press('Home');
        expect(focusedRow()).toBe(`n${count - 1}`);
    });
});
