// @vitest-environment jsdom

import { act, createElement } from 'react';
import { expect, test, vi } from 'vitest';
import type { SessionAssetSyncState } from '../../../shared/sessionAssetSyncTypes';
import { mount } from '../../__tests__/mount';

vi.mock('../SessionAssetSyncBanner.css', () => ({}));

import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../session/sessionBridge';
import { SessionAssetSyncBanner } from '../SessionAssetSyncBanner';

const onCancel = vi.fn();

function banner(assetSync: Partial<SessionAssetSyncState>) {
    setSessionSnapshot({
        ...getSessionBridgeState().snapshot,
        assetSync: {
            assetCount: 1,
            bytesDone: 0,
            bytesTotal: 10,
            peers: [],
            syncId: 'sync',
            ...assetSync,
        },
        status: 'connected',
    });
    return mount(createElement(SessionAssetSyncBanner, { onCancel }));
}

test('anyone can cancel what everyone waits for', () => {
    const button = banner({}).querySelector('button')!;
    act(() => button.click());
    expect(onCancel).toHaveBeenCalledOnce();
});

test('a guest cannot cancel a download only they wait for', () => {
    const shown = banner({ isOwnDownload: true });
    expect(shown.textContent).toContain('Syncing 1 asset');
    expect(shown.querySelector('button')).toBeNull();
});
