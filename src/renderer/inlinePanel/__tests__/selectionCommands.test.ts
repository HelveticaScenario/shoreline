// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import { installKeymap, mergeKeymap } from '../../keybindings/keymap';
import { bindSurfaceCommands } from '../../keybindings/surfaceCommands';
import { selectionCommands } from '../selectionCommands';

const onRemove = vi.fn();
const onSelect = vi.fn();
let panel: HTMLDivElement;
let dispose: () => void;

beforeEach(() => {
    onRemove.mockReset();
    onSelect.mockReset();
    panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.append(panel);
    panel.focus();
    dispose = installKeymap(
        mergeKeymap(DEFAULT_KEYMAP, [], 'darwin'),
        window,
    ).dispose;
});

afterEach(() => {
    dispose();
    panel.remove();
});

/** Shows a panel with `selected`; presses `key` in it. Whether a binding took it. */
function press(selected: number | null, key: string): boolean {
    const unbind = bindSurfaceCommands(
        panel,
        selectionCommands(selected, { onRemove, onSelect }),
    );
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
    });
    panel.dispatchEvent(event);
    unbind();
    return event.defaultPrevented;
}

test.each(['Delete', 'Backspace'])('%s removes the selected point', (key) => {
    expect(press(2, key)).toBe(true);
    expect(onRemove.mock.calls).toEqual([[2]]);
});

test('Escape deselects', () => {
    expect(press(0, 'Escape')).toBe(true);
    expect(onSelect.mock.calls).toEqual([[null]]);
});

test.each(['Delete', 'Escape'])(
    'with nothing selected, %s is left alone',
    (key) => {
        expect(press(null, key)).toBe(false);
        expect(onRemove).not.toHaveBeenCalled();
        expect(onSelect).not.toHaveBeenCalled();
    },
);

test('a rebound key removes the point, and the old one no longer does', () => {
    dispose();
    dispose = installKeymap(
        mergeKeymap(
            DEFAULT_KEYMAP,
            [
                { command: '-shoreline.liveUi.deleteSelected', key: 'delete' },
                {
                    command: '-shoreline.liveUi.deleteSelected',
                    key: 'backspace',
                },
                { command: 'shoreline.liveUi.deleteSelected', key: 'x' },
            ],
            'darwin',
        ),
        window,
    ).dispose;
    expect(press(1, 'Delete')).toBe(false);
    expect(press(1, 'x')).toBe(true);
    expect(onRemove.mock.calls).toEqual([[1]]);
});
