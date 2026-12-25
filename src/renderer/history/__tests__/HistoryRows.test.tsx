// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, test, vi } from 'vitest';
import {
    bindPanelCommands,
    runSurfaceCommand,
} from '../../keybindings/surfaceCommands';
import { history, sendMenuAction, showContextMenu } from './fakeHistoryApi';
import { FILE, flush, rowEl, setUpPanel, show } from './panelHarness';

vi.mock('../../electronAPI', () => import('./fakeHistoryApi'));

setUpPanel();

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

    test('a tag refetches the history', async () => {
        await openMenu('u2');
        const before = history.get.mock.calls.length;
        menu().choose('Star');
        await flush();
        expect(history.get.mock.calls.length).toBe(before + 1);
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

        act(() => rowEl(container, 'u1').click());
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
        expect(history.source).toHaveBeenCalledWith(FILE, 'u0');
    });
});
