// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { FormatterSettingsTab } from '../FormatterSettingsTab';
import { formatDsl } from '../monaco/formattingProvider';
import type { AppConfig } from '../../../shared/ipcTypes';

let root: Root | null = null;
let container: HTMLElement | null = null;

function wetCheckbox(config: AppConfig, onConfigChange = vi.fn()) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
        root!.render(
            createElement(FormatterSettingsTab, { config, onConfigChange }),
        );
    });
    const label = [...container.querySelectorAll('label')].find((l) =>
        l.textContent?.includes('.wet()'),
    );
    return label!.querySelector('input') as HTMLInputElement;
}

beforeEach(() => {
    (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
});

describe('Formatter settings — Wet Mix', () => {
    test('is ticked when the config leaves it unset', () => {
        expect(wetCheckbox({}).checked).toBe(true);
    });

    test('unticking it makes Format Document put .wet on its own line', async () => {
        const onConfigChange = vi.fn();
        const checkbox = wetCheckbox(
            { prettier: { printWidth: 60 } },
            onConfigChange,
        );
        act(() => checkbox.click());

        const { prettier } = onConfigChange.mock.calls[0][0] as AppConfig;
        expect(prettier).toEqual({ printWidth: 60, wetOnSameLine: false });
        expect(
            await formatDsl(
                `out: $saw('c3').lpf('800hz').delay('1/8', {feedback: 3}).wet(2)`,
                prettier,
            ),
        ).toContain(`.delay('1/8', { feedback: 3 })\n  .wet(2)`);
    });
});
