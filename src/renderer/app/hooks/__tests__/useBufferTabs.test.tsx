// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const calls: string[] = [];
vi.mock('../../../electronAPI', () => ({
    default: {
        session: {
            openFile: async (rel: string) => {
                calls.push(`openFile ${rel}`);
                return { content: 'a', savedContent: 'a' };
            },
            openSharedEditor: async (rel: string) => {
                calls.push(`openSharedEditor ${rel}`);
            },
        },
    },
}));

import { setSessionSnapshot } from '../../../session/sessionBridge';
import { useBufferTabs } from '../useBufferTabs';

afterEach(() => {
    calls.length = 0;
    setSessionSnapshot({
        clockOffsetMs: 0,
        fileTree: [],
        hostName: null,
        peers: [],
        role: null,
        roomCode: null,
        selfId: null,
        selfName: '',
        status: 'disconnected',
        workspaceRoot: null,
    });
});

test('a session tab opens only once the Host lists its shared editor', async () => {
    setSessionSnapshot({
        clockOffsetMs: 0,
        fileTree: [],
        hostName: 'Alice',
        peers: [],
        role: 'guest',
        roomCode: 'reef',
        selfId: 'guest-1',
        selfName: 'Bob',
        status: 'connected',
        workspaceRoot: '/ws',
    });
    const dispatch = vi.fn(() => {
        calls.push('dispatch');
    });
    let tabs: ReturnType<typeof useBufferTabs> | null = null;
    function Probe() {
        tabs = useBufferTabs({
            activeBufferId: undefined,
            buffers: [],
            defaultPatch: '',
            dispatch,
            saveFile: async () => undefined,
            showError: () => {},
            showNotice: () => {},
            workspaceRoot: '/ws',
        });
        return null;
    }
    mount(createElement(Probe));
    await act(async () => {
        await tabs!.openFile('b.sl');
    });
    expect(calls).toEqual([
        'openFile b.sl',
        'openSharedEditor b.sl',
        'dispatch',
    ]);
});
