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
    const section = (heading: string) =>
        [...tab.querySelectorAll('.settings-section')].find(
            (s) => s.querySelector('h3')?.textContent === heading,
        )!;
    const input = (heading: string) =>
        section(heading).querySelector('input') as HTMLInputElement;
    const checkbox = (heading: string) =>
        section(heading).querySelector('[role="checkbox"]') as HTMLElement;
    const select = (heading: string) =>
        section(heading).querySelector(
            '[role="combobox"]',
        ) as HTMLButtonElement;
    const choose = (heading: string, optionLabel: string) => {
        act(() => select(heading).click());
        const option = [
            ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
        ].find((el) => el.textContent?.trim() === optionLabel)!;
        act(() => option.click());
    };
    const changes = () =>
        onConfigChange.mock.calls.map(([partial]) => partial as AppConfig);
    return { changes, checkbox, choose, input, select };
}

/** What the tab shows for `config`, read by heading. */
function shown(config: AppConfig) {
    const { checkbox, input, select } = tabFor(config);
    return {
        printWidth: input('Print Width').value,
        quotes: select('Quotes').textContent?.trim(),
        semi: checkbox('Semicolons').getAttribute('aria-checked') === 'true',
        tabWidth: input('Tab Width').value,
        trailingComma: select('Trailing Commas').textContent?.trim(),
        wetOnSameLine:
            checkbox('Wet Mix').getAttribute('aria-checked') === 'true',
    };
}

describe('the formatter settings', () => {
    test('show the built-in defaults for an empty config', () => {
        expect(shown({})).toEqual({
            printWidth: '60',
            quotes: "Single: 'text'",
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
            quotes: 'Double: "text"',
            semi: true,
            tabWidth: '4',
            trailingComma: 'none',
            wetOnSameLine: false,
        });
    });

    test('unticking Wet Mix keeps the rest of the config', () => {
        const { changes, checkbox } = tabFor({ prettier: { printWidth: 99 } });
        act(() => checkbox('Wet Mix').click());
        expect(changes()).toEqual([
            { prettier: { printWidth: 99, wetOnSameLine: false } },
        ]);
    });

    test('a print width typed in is written as a number', () => {
        const { changes, input } = tabFor({});
        const width = input('Print Width');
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
        const { changes, choose } = tabFor({
            prettier: { singleQuote: true },
        });
        choose('Quotes', 'Backtick: `text`');
        expect(changes()).toEqual([
            { prettier: { quotes: 'backtick', singleQuote: undefined } },
        ]);
    });
});
