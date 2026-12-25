// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
    SessionPeer,
    SessionPeerAssetProgress,
} from '../../shared/sessionTypes';
import { mount } from '../__tests__/mount';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../session/sessionBridge';
import { SessionAssetSyncBanner } from './SessionAssetSyncBanner';

const disconnected = getSessionBridgeState().snapshot;
const PEOPLE = ['Alex', 'Sam', 'Kai', 'Noa', 'Ana', 'Mia', 'Leo'].map(
    (name): SessionPeer => ({
        color: '#5ec2f2',
        id: `id-${name}`,
        name,
        role: 'guest',
    }),
);

afterEach(() => setSessionSnapshot(disconnected));

function progress(
    name: string,
    bytesDone: number,
    rest: Partial<SessionPeerAssetProgress> = {},
): SessionPeerAssetProgress {
    return {
        bytesDone,
        bytesTotal: 2048,
        done: false,
        peerId: `id-${name}`,
        reported: true,
        ...rest,
    };
}

function show(
    peers: SessionPeerAssetProgress[],
    onCancel = () => {},
): HTMLElement {
    setSessionSnapshot({
        ...disconnected,
        assetSync: { peers },
        peers: PEOPLE,
        role: 'guest',
        selfId: 'id-Sam',
        status: 'connected',
    });
    return mount(<SessionAssetSyncBanner onCancel={onCancel} />);
}

/** Each row as it looks: the name, how full its bar is, if any, and the state. */
function rows(banner: HTMLElement) {
    return [...banner.querySelectorAll('li')].map((row) => {
        const [name, state] = row.querySelectorAll('span');
        const fill = row.querySelector<HTMLElement>('.session-asset-sync-fill');
        return [name.textContent, fill?.style.width, state.textContent];
    });
}

describe('SessionAssetSyncBanner', () => {
    it("shows each person's own progress and state", () => {
        const banner = show([
            progress('Alex', 1024),
            progress('Sam', 2047),
            progress('Kai', 2048),
            progress('Noa', 0, { bytesTotal: 0 }),
            progress('Ana', 0, { bytesTotal: 0, reported: false }),
            progress('Mia', 0, { bytesTotal: 0, done: true }),
            progress('Leo', 512, { done: true, error: 'Timed out' }),
        ]);

        expect(rows(banner)).toEqual([
            ['Alex', '50%', '50% · 1 KB / 2 KB'],
            ['You', '99%', '99% · 2 KB / 2 KB'],
            ['Kai', '100%', 'Getting ready…'],
            ['Noa', '100%', 'Getting ready…'],
            ['Ana', '0%', 'Waiting…'],
            ['Mia', '100%', 'Ready'],
            ['Leo', undefined, 'Timed out'],
        ]);
        expect(banner.querySelector('li.error')?.textContent).toContain('Leo');
        expect(banner.querySelector('li.ready')?.textContent).toContain('Mia');
        expect(banner.querySelector('[role="status"]')?.textContent).toContain(
            '1 of 7 ready',
        );
    });

    it('leaves out the count when one person downloads', () => {
        const banner = show([progress('Alex', 0)]);
        expect(rows(banner)).toEqual([['Alex', '0%', '0% · 0 B / 2 KB']]);
        expect(banner.textContent).not.toContain('ready');
    });

    it("draws a bar in its person's color, and reads it out", () => {
        const bar = show([progress('Alex', 1024)]).querySelector<HTMLElement>(
            '[role="progressbar"]',
        )!;
        const fill = bar.firstElementChild as HTMLElement;
        expect(fill.style.backgroundColor).toBe('rgb(94, 194, 242)');
        expect(bar.getAttribute('aria-label')).toBe('Alex');
        expect(bar.getAttribute('aria-valuenow')).toBe('50');
        expect(bar.getAttribute('aria-valuetext')).toBe('50% · 1 KB / 2 KB');
    });

    it('cancels from its button', () => {
        const onCancel = vi.fn();
        const banner = show([progress('Alex', 1024)], onCancel);
        act(() => banner.querySelector('button')!.click());
        expect(onCancel).toHaveBeenCalledOnce();
    });
});
