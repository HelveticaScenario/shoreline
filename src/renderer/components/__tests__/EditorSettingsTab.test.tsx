// @vitest-environment jsdom

import { act, createElement } from 'react';
import { expect, test, vi } from 'vitest';

vi.mock('../fonts', () => ({ useInstalledSystemFonts: () => [] }));

import { mount } from '../../__tests__/mount';
import type { AppConfig } from '../../../shared/ipcTypes';
import { EditorSettingsTab } from '../EditorSettingsTab';

function playingCodeToggle(config: AppConfig) {
    const onConfigChange = vi.fn();
    const tab = mount(
        createElement(EditorSettingsTab, { config, onConfigChange }),
    );
    const checkbox = [...tab.querySelectorAll('.settings-section')]
        .find(
            (each) =>
                each.querySelector('h3')?.textContent ===
                'Show Playing Code Beside Edits',
        )!
        .querySelector('[role="checkbox"]') as HTMLElement;
    return { checkbox, onConfigChange };
}

test('the playing code shows until it is turned off', () => {
    const { checkbox, onConfigChange } = playingCodeToggle({});
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    act(() => checkbox.click());
    expect(onConfigChange).toHaveBeenCalledWith({ showPlayingCode: false });
});

test('the toggle is off when the config turns the playing code off', () => {
    const { checkbox } = playingCodeToggle({ showPlayingCode: false });
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
});
