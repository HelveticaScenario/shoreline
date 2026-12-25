// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from '../__tests__/mount';
import { FormatterSettingsTab } from '../components/FormatterSettingsTab';
import { queryClient } from './client';
import { changeConfig, configQuery, useConfig } from './config';

vi.mock('../electronAPI', () => ({
    default: { config: { write: () => Promise.resolve() } },
}));

function Settings() {
    const { config } = useConfig();
    return (
        <FormatterSettingsTab config={config} onConfigChange={changeConfig} />
    );
}

test('an input shows what was typed as soon as its event ends', () => {
    queryClient.setQueryData(configQuery.queryKey, {
        prettier: { printWidth: 100 },
    });
    const input = mount(
        <QueryClientProvider client={queryClient}>
            <Settings />
        </QueryClientProvider>,
    ).querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(input.value).toBe('100');

    let afterEvent = '';
    act(() => {
        // React tracks writes to the input's own `value`, so typing is a write
        // through the prototype's setter.
        Reflect.set(HTMLInputElement.prototype, 'value', '1200', input);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        afterEvent = input.value;
    });
    expect(afterEvent).toBe('1200');
});
