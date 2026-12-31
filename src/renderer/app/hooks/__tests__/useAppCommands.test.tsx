// @vitest-environment jsdom

import { act, createElement, useState } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const api = vi.hoisted(() => {
    const menu = { save: () => {} };
    const named: Record<string, unknown> = {
        menu: { setSaveEnabled: vi.fn() },
        onMenuSave: (run: () => void) => {
            menu.save = run;
            return () => {};
        },
        syphon: { isSupported: async () => false },
    };
    return {
        electronAPI: new Proxy(named, {
            get: (_, key: string) => named[key] ?? (() => () => {}),
        }),
        menu,
        setSaveEnabled: (
            named.menu as { setSaveEnabled: ReturnType<typeof vi.fn> }
        ).setSaveEnabled,
    };
});
vi.mock('../../../electronAPI', () => ({ default: api.electronAPI }));

import { contextKeys } from '../../../keybindings/contextKey';
import { type AppCommandHandlers, useAppCommands } from '../useAppCommands';

test('Save greys out for a guest, and its shortcut still says why', () => {
    const save = vi.fn();
    let setCanSave!: (canSave: boolean) => void;
    function Commands() {
        const [canSave, set] = useState(true);
        setCanSave = set;
        useAppCommands(canSave, { save } as unknown as AppCommandHandlers);
        return null;
    }
    mount(createElement(Commands));
    expect(contextKeys.get('savedByHost')).toBe(false);
    expect(api.setSaveEnabled).toHaveBeenLastCalledWith(true);

    act(() => setCanSave(false));
    expect(contextKeys.get('savedByHost')).toBe(true);
    expect(api.setSaveEnabled).toHaveBeenLastCalledWith(false);
    act(() => api.menu.save());
    expect(save).toHaveBeenCalledOnce();
});
