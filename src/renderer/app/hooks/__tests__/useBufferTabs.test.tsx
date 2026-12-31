// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const calls: string[] = [];
const isAway = { current: false };
vi.mock('../../../electronAPI', () => ({
    default: {
        session: {
            createUntitled: async () => {
                calls.push('createUntitled');
                if (isAway.current) {
                    throw new Error('Not connected');
                }
                return { path: 'untitled:1' };
            },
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

import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../../session/sessionBridge';
import { useBufferTabs } from '../useBufferTabs';

const idle = getSessionBridgeState().snapshot;

beforeEach(() => {
    calls.length = 0;
    isAway.current = false;
    setSessionSnapshot(idle);
});

function renderTabs() {
    let tabs!: ReturnType<typeof useBufferTabs>;
    function Probe() {
        tabs = useBufferTabs({
            activeBufferId: undefined,
            buffers: [],
            defaultPatch: '',
            dispatch: ({ type }) => {
                calls.push(`dispatch ${type}`);
            },
            saveFile: async () => undefined,
            showError: (message) => {
                calls.push(`error ${message}`);
            },
            showNotice: () => {},
            workspaceRoot: '/ws',
        });
        return null;
    }
    mount(createElement(Probe));
    return () => tabs;
}

test('a session tab opens only once the Host lists its shared editor', async () => {
    setSessionSnapshot({
        ...idle,
        role: 'guest',
        status: 'connected',
        workspaceRoot: '/ws',
    });
    const tabs = renderTabs();
    await act(async () => {
        await tabs().openFile('b.sl');
    });
    expect(calls).toEqual([
        'openFile b.sl',
        'openSharedEditor b.sl',
        'dispatch openRemoteFile',
    ]);
});

test('a guest that lost the host makes no new file of its own in the session', async () => {
    setSessionSnapshot({ ...idle, role: 'guest', status: 'connected' });
    isAway.current = true;
    const tabs = renderTabs();
    await act(async () => tabs().createUntitledFile());
    expect(calls).toEqual(['createUntitled', 'error Not connected']);
});

test('tabs opened while the Host’s session connects open in it, shared', async () => {
    const hosting = { ...idle, role: 'host' as const, workspaceRoot: '/ws' };
    setSessionSnapshot({ ...hosting, status: 'connecting' });
    const tabs = renderTabs();
    let opening!: Promise<void>;
    await act(async () => {
        opening = tabs().openFile('b.sl');
        tabs().createUntitledFile();
    });
    expect(calls).toEqual([]);
    await act(async () => {
        setSessionSnapshot({ ...hosting, status: 'connected' });
        await opening;
    });
    expect(calls.toSorted()).toEqual([
        'createUntitled',
        'dispatch openRemoteFile',
        'dispatch openRemoteUntitled',
        'openFile b.sl',
        'openSharedEditor b.sl',
    ]);
});
