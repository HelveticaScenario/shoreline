import { EventEmitter } from 'node:events';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { IPC_CHANNELS } from '../../shared/ipcTypes';
import type { ElectronAPI } from '../preload';

const exposed: { electronAPI?: ElectronAPI } = {};
const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(),
    send: vi.fn(),
});

vi.mock('electron/renderer', () => ({
    contextBridge: {
        exposeInMainWorld: (_key: string, api: ElectronAPI) => {
            exposed.electronAPI = api;
        },
    },
    ipcRenderer,
}));

let api: ElectronAPI;

beforeAll(async () => {
    await import('../preload');
    api = exposed.electronAPI!;
});

beforeEach(() => {
    ipcRenderer.invoke.mockReset().mockResolvedValue(undefined);
});

test('a method forwards every argument to its channel and returns the reply', async () => {
    const reply = { path: 'a.sl', savedContent: '' };
    ipcRenderer.invoke.mockResolvedValue(reply);

    await expect(
        api.session.promoteUntitled('untitled', 'a.sl', 'text'),
    ).resolves.toBe(reply);
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(
        IPC_CHANNELS.SESSION_PROMOTE_UNTITLED,
        'untitled',
        'a.sl',
        'text',
    );
});

test('a method rejects with the message its handler threw', async () => {
    ipcRenderer.invoke.mockRejectedValue(
        new Error(
            "Error invoking remote method 'modular:config:read': Error: no config",
        ),
    );
    await expect(api.config.read()).rejects.toThrow(/^no config$/);
});

test('a namespace holds its calls and its subscriptions', async () => {
    await api.config.read();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_CHANNELS.CONFIG_READ);

    const seen = vi.fn();
    const stop = api.config.onChange(seen);
    ipcRenderer.emit(IPC_CHANNELS.CONFIG_ON_CHANGE, {}, { fontSize: 20 });
    stop();
    ipcRenderer.emit(IPC_CHANNELS.CONFIG_ON_CHANGE, {}, { fontSize: 21 });
    expect(seen.mock.calls).toEqual([[{ fontSize: 20 }]]);
});
