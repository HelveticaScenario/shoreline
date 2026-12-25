// @vitest-environment jsdom

/** Typing in an open dropdown finds options; it never plays notes. */

import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../__tests__/mount';
import { Dialog, Select } from '../components/ui';
import { createKeyboardMidi, type KeyboardMidi } from './keyboardMidi';

const sendNote = vi.fn(async () => {});
let midi: KeyboardMidi;
let uninstall: () => void;

beforeEach(() => {
    sendNote.mockClear();
    midi = createKeyboardMidi(sendNote);
    uninstall = midi.install();
});

afterEach(() => uninstall());

const dropdown = (
    <Select
        value="fira"
        onChange={() => {}}
        options={[
            { label: 'Fira Code', value: 'fira' },
            { label: 'Menlo', value: 'menlo' },
        ]}
    />
);

async function openDropdown() {
    const trigger = document.querySelector<HTMLElement>('[role="combobox"]')!;
    act(() => {
        trigger.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true }),
        );
        trigger.focus();
        trigger.click();
    });
    // Focus moves into the list a frame after it opens.
    await vi.waitFor(() =>
        expect(
            document.activeElement!.closest('[role="listbox"]'),
        ).not.toBeNull(),
    );
}

/** Whether the mode took a key pressed where the focus is. */
function claims(code: string): boolean {
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code,
    });
    const reached = vi.fn((e: Event) => e.stopPropagation());
    document.addEventListener('keydown', reached, { capture: true });
    act(() => void document.activeElement!.dispatchEvent(event));
    document.removeEventListener('keydown', reached, { capture: true });
    return reached.mock.calls.length === 0;
}

test('opening a dropdown ends the mode', async () => {
    mount(dropdown);
    midi.setActive(true);
    expect(claims('KeyZ')).toBe(true);
    sendNote.mockClear();

    await openDropdown();
    expect(midi.getState().active).toBe(false);
    expect(claims('KeyZ')).toBe(false);
});

test('a dropdown open in a dialog pauses the mode', async () => {
    mount(
        <Dialog open title="Module Profile">
            {dropdown}
        </Dialog>,
    );
    midi.setActive(true);
    await openDropdown();
    expect(midi.getState().active).toBe(true);
    expect(claims('KeyZ')).toBe(false);
    expect(claims('Escape')).toBe(false);
    expect(sendNote).not.toHaveBeenCalled();
});
