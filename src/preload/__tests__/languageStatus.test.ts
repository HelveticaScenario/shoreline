import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import {
    IPC_CHANNELS,
    LANGUAGE_SERVER_CONNECT_CHANNEL,
    LANGUAGE_SERVER_PORT_MESSAGE,
} from '../../shared/ipcTypes';
import type { LanguageStatus } from '../../shared/languageTooling';
import type { ElectronAPI } from '../preload';

const { exposed, bus } = vi.hoisted(() => ({
    bus: { current: null as EventEmitter | null },
    exposed: {} as { electronAPI?: ElectronAPI },
}));

vi.mock('electron/renderer', async () => {
    const { EventEmitter: Emitter } = await import('node:events');
    bus.current = new Emitter();
    return {
        contextBridge: {
            exposeInMainWorld: (_name: string, api: ElectronAPI) => {
                exposed.electronAPI = api;
            },
        },
        ipcRenderer: bus.current,
    };
});

test('a page that subscribes late gets the latest language status', async () => {
    await import('../preload');
    const { onStatus } = exposed.electronAPI!.languageServer;
    const send = (status: LanguageStatus) =>
        bus.current!.emit(IPC_CHANNELS.LANGUAGE_STATUS, {}, status);
    const failed: LanguageStatus = {
        message: 'The language server keeps crashing.',
        server: 'failed',
        typeChecker: 'starting',
    };
    const ready: LanguageStatus = { server: 'ready', typeChecker: 'ready' };

    const early: LanguageStatus[] = [];
    onStatus((status) => early.push(status));
    expect(early).toEqual([]);
    send(failed);

    const late: LanguageStatus[] = [];
    const unsubscribe = onStatus((status) => late.push(status));
    send(ready);
    unsubscribe();
    send(failed);

    expect(late).toEqual([failed, ready]);
    expect(early).toEqual([failed, ready, failed]);
});

test("the language server's port reaches the page with the id it was asked for", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal('window', { postMessage });
    try {
        await import('../preload');
        const port = {};
        bus.current!.emit(
            LANGUAGE_SERVER_CONNECT_CHANNEL,
            { ports: [port] },
            { id: 'a' },
        );
        expect(postMessage.mock.calls).toEqual([
            [{ id: 'a', type: LANGUAGE_SERVER_PORT_MESSAGE }, '*', [port]],
        ]);
    } finally {
        vi.unstubAllGlobals();
    }
});
