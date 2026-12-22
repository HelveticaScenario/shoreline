// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import type { SessionPeerAssetProgress } from '../../shared/sessionTypes';
import { mount } from '../__tests__/mount';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../session/sessionBridge';
import { SessionAssetSyncBanner } from './SessionAssetSyncBanner';

const disconnected = getSessionBridgeState().snapshot;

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
        name,
        peerId: name,
        reported: true,
        ...rest,
    };
}

function show(peers: SessionPeerAssetProgress[]): HTMLElement {
    setSessionSnapshot({
        ...disconnected,
        assetSync: { peers, syncId: 's' },
        role: 'guest',
        selfId: 'Sam',
        status: 'connected',
    });
    return mount(<SessionAssetSyncBanner onCancel={() => {}} />);
}

function rows(banner: HTMLElement): Array<Array<string | null>> {
    return [...banner.querySelectorAll('[role="progressbar"]')].map((bar) => [
        bar.getAttribute('aria-label'),
        bar.getAttribute('aria-valuenow'),
        bar.getAttribute('aria-valuetext'),
    ]);
}

describe('SessionAssetSyncBanner', () => {
    it("shows each person's own progress and state", () => {
        const banner = show([
            progress('Alex', 1024),
            progress('Sam', 2047),
            progress('Kai', 2048),
            progress('Ana', 0, { bytesTotal: 0, reported: false }),
            progress('Mia', 0, { bytesTotal: 0, done: true }),
            progress('Leo', 512, { done: true, error: 'Timed out' }),
        ]);

        expect(rows(banner)).toEqual([
            ['Alex', '50', '50% · 1 KB / 2 KB'],
            ['You', '99', '99% · 2 KB / 2 KB'],
            ['Kai', '100', 'Getting ready…'],
            ['Ana', '0', 'Waiting…'],
            ['Mia', '100', 'Ready'],
            ['Leo', '25', 'Timed out'],
        ]);
        expect(banner.querySelector('[role="status"]')?.textContent).toContain(
            '1 of 6 ready',
        );
    });

    it('leaves out the count when one person downloads', () => {
        const banner = show([progress('Alex', 0)]);
        expect(rows(banner)).toEqual([['Alex', '0', '0% · 0 B / 2 KB']]);
        expect(banner.textContent).not.toContain('ready');
    });
});
