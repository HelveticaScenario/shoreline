import { onlineManager } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';
import type { AppConfig } from '../../shared/ipcTypes';

const main = vi.hoisted(() => ({
    push: undefined as ((config: AppConfig) => void) | undefined,
    read: vi.fn<() => Promise<AppConfig>>(),
    write: vi.fn((_partial: AppConfig) => Promise.resolve()),
}));

vi.mock('../electronAPI', () => ({
    default: {
        config: {
            onChange: (listener: (config: AppConfig) => void) => {
                main.push = listener;
            },
            read: main.read,
            write: main.write,
        },
    },
}));

const { queryClient } = await import('./client');
const { changeConfig, configQuery, watchConfig } = await import('./config');

const cached = () => queryClient.getQueryData(configQuery.queryKey);

/** Starts the first read and returns the function that lands its reply. */
function startRead(): (config: AppConfig) => Promise<void> {
    const reply = Promise.withResolvers<AppConfig>();
    main.read.mockReturnValueOnce(reply.promise);
    const fetched = queryClient.ensureQueryData(configQuery);
    return async (config) => {
        reply.resolve(config);
        await fetched;
    };
}

beforeEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    onlineManager.setOnline(true);
    watchConfig();
});

test('a change to the file outlasts a first read that left before it', async () => {
    const landRead = startRead();
    main.push!({ fontSize: 20 });
    await landRead({ fontSize: 12 });
    expect(cached()).toEqual({ fontSize: 20 });
});

test('a change to the file replaces the whole config', async () => {
    await startRead()({ font: 'Iosevka', fontSize: 12 });
    main.push!({ fontSize: 20 });
    expect(cached()).toEqual({ fontSize: 20 });
});

test('a setting changed here shows at once and writes only itself', async () => {
    await startRead()({ font: 'Iosevka', fontSize: 12 });
    changeConfig({ fontSize: 20 });
    expect(cached()).toEqual({ font: 'Iosevka', fontSize: 20 });
    expect(main.write).toHaveBeenCalledExactlyOnceWith({ fontSize: 20 });
});

test('a setting changed before the first read does not pass for the whole config', async () => {
    const landRead = startRead();
    changeConfig({ fontSize: 20 });
    expect(cached()).toBeUndefined();
    expect(main.write).toHaveBeenCalledExactlyOnceWith({ fontSize: 20 });
    await landRead({ font: 'Iosevka', fontSize: 12 });
    expect(cached()).toEqual({ font: 'Iosevka', fontSize: 12 });
});

test('the config is read while the machine is offline', async () => {
    onlineManager.setOnline(false);
    await startRead()({ fontSize: 12 });
    expect(cached()).toEqual({ fontSize: 12 });
});
