// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const calls: string[] = [];
vi.mock('../../../electronAPI', () => ({
    default: {
        filesystem: { readFile: async () => '' },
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

import {
    followPeer,
    getFollowedPeerId,
    releasePeer,
} from '../../../session/peerFollow';
import { setSessionSnapshot } from '../../../session/sessionBridge';
import type { EditorBuffer } from '../../../types/editor';
import { useBufferTabs } from '../useBufferTabs';

afterEach(() => {
    calls.length = 0;
    releasePeer();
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

/** Two untitled tabs, the first of them shown. */
function untitledTabs(dispatch: () => void = () => {}) {
    let tabs: ReturnType<typeof useBufferTabs> | null = null;
    const buffers = ['untitled-1', 'untitled-2'].map((id): EditorBuffer => ({
        content: '',
        dirty: false,
        id,
        kind: 'untitled',
    }));
    function Probe() {
        tabs = useBufferTabs({
            activeBufferId: 'untitled-1',
            buffers,
            defaultPatch: '',
            dispatch,
            saveFile: async () => undefined,
            workspaceRoot: '/ws',
        });
        return null;
    }
    mount(createElement(Probe));
    return tabs!;
}

test('closing the shown tab ends a follow before the tab closes; closing another does not', async () => {
    const followedAtClose: (string | null)[] = [];
    const tabs = untitledTabs(() => followedAtClose.push(getFollowedPeerId()));
    followPeer('ana');
    await act(() => tabs.closeBuffer('untitled-2'));
    await act(() => tabs.closeBuffer('untitled-1'));
    expect(followedAtClose).toEqual(['ana', null]);
});

test.each<[string, (tabs: ReturnType<typeof useBufferTabs>) => unknown]>([
    ['turning to another tab', (tabs) => tabs.setActiveBufferId('untitled-2')],
    ['opening a file', (tabs) => tabs.openFile('b.sl')],
    ['making a file', (tabs) => tabs.createUntitledFile()],
])('%s ends a follow', async (_, turn) => {
    const tabs = untitledTabs();
    followPeer('ana');
    await act(async () => {
        await turn(tabs);
    });
    expect(getFollowedPeerId()).toBeNull();
});
