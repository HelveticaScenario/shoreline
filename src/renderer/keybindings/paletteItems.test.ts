import { afterEach, expect, test } from 'vitest';
import { registerCommand, unregisterCommand } from './commands';
import { contextKeys } from './contextKey';
import { buildPaletteItems } from './paletteItems';

afterEach(() => {
    unregisterCommand('shoreline.save');
    contextKeys.reset();
});

test('a command is listed while its when-clause holds', () => {
    registerCommand('shoreline.save', () => {}, {
        label: 'Save',
        when: '!savedByHost',
    });
    const listed = () => buildPaletteItems(null).map((item) => item.id);

    expect(listed()).toEqual(['shoreline.save']);
    contextKeys.set('savedByHost', true);
    expect(listed()).toEqual([]);
});
