// @vitest-environment jsdom

import { act, createElement } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import type { AppConfig } from '../../../shared/ipcTypes';
import { FormatterSettingsTab } from '../FormatterSettingsTab';

/** The settings tab for `config`, and what it asks to change. */
function tabFor(config: AppConfig) {
    const onConfigChange = vi.fn();
    const tab = mount(
        createElement(FormatterSettingsTab, { config, onConfigChange }),
    );
    /** The input or select under the heading `heading`. */
    const control = (heading: string) =>
        [...tab.querySelectorAll('.settings-section')]
            .find((s) => s.querySelector('h3')?.textContent === heading)!
            .querySelector('input, select') as HTMLInputElement &
            HTMLSelectElement;
    const changes = () =>
        onConfigChange.mock.calls.map(([partial]) => partial as AppConfig);
    return { changes, control };
}

/** What the tab shows for `config`, read by heading. */
function shown(config: AppConfig) {
    const { control } = tabFor(config);
    return {
        printWidth: control('Print Width').value,
        quotes: control('Quotes').value,
        semi: control('Semicolons').checked,
        tabWidth: control('Tab Width').value,
        trailingComma: control('Trailing Commas').value,
        wetOnSameLine: control('Wet Mix').checked,
    };
}

describe('the formatter settings', () => {
    test('show the built-in defaults for an empty config', () => {
        expect(shown({})).toEqual({
            printWidth: '60',
            quotes: 'single',
            semi: false,
            tabWidth: '2',
            trailingComma: 'all',
            wetOnSameLine: true,
        });
    });

    test('show the config', () => {
        expect(
            shown({
                prettier: {
                    printWidth: 99,
                    quotes: 'double',
                    semi: true,
                    tabWidth: 4,
                    trailingComma: 'none',
                    wetOnSameLine: false,
                },
            }),
        ).toEqual({
            printWidth: '99',
            quotes: 'double',
            semi: true,
            tabWidth: '4',
            trailingComma: 'none',
            wetOnSameLine: false,
        });
    });

    test('unticking Wet Mix keeps the rest of the config', () => {
        const { changes, control } = tabFor({ prettier: { printWidth: 99 } });
        act(() => control('Wet Mix').click());
        expect(changes()).toEqual([
            { prettier: { printWidth: 99, wetOnSameLine: false } },
        ]);
    });

    test('a print width typed in is written as a number', () => {
        const { changes, control } = tabFor({});
        const width = control('Print Width');
        act(() => {
            Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                'value',
            )!.set!.call(width, '80');
            width.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(changes()).toEqual([{ prettier: { printWidth: 80 } }]);
    });

    test('a quote chosen replaces the single-quote setting', () => {
        const { changes, control } = tabFor({
            prettier: { singleQuote: true },
        });
        const quotes = control('Quotes');
        act(() => {
            quotes.value = 'backtick';
            quotes.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(changes()).toEqual([
            { prettier: { quotes: 'backtick', singleQuote: undefined } },
        ]);
    });
});
