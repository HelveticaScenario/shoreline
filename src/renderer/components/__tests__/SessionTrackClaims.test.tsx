// @vitest-environment jsdom

import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../../electronAPI', () => ({ default: { session: {} } }));
vi.mock('../../session/sessionBridge', () => ({
    toSessionBufferPath: (bufferId: string) => bufferId,
}));

import type { SessionSnapshot } from '../../../shared/sessionTypes';
import { SONG_PEER_ID } from '../../../shared/song/songTypes';
import { SessionTrackClaims } from '../SessionTrackClaims';

const SNAPSHOT = {
    claims: {},
    peers: [],
    selfId: 'me',
    status: 'connected',
} as unknown as SessionSnapshot;

const trackNames = (root: HTMLElement) =>
    [...root.querySelectorAll('.session-track-name')].map((n) => n.textContent);

describe('SessionTrackClaims', () => {
    it("lists only the shown buffer's tracks right after a tab switch", () => {
        const show = (bufferId: string, code: string) =>
            mount(
                createElement(SessionTrackClaims, {
                    activeBufferId: bufferId,
                    activeCode: code,
                    snapshot: SNAPSHOT,
                }),
            );
        expect(trackNames(show('drums.sl', "kick: $sine('c1')\n"))).toEqual([
            'kick',
        ]);
        expect(trackNames(show('bass.sl', "bass: $saw('c2')\n"))).toEqual([
            'bass',
        ]);
    });
});

it("names the host's song as the owner of the tracks it claims", () => {
    const root = mount(
        createElement(SessionTrackClaims, {
            activeBufferId: 'acid.sl',
            activeCode: "bass: $saw('c2')\nlead: $sine('e4')\n",
            snapshot: {
                ...SNAPSHOT,
                claims: {
                    'acid.sl': {
                        'track:bass': {
                            mode: 'explicit',
                            peerId: SONG_PEER_ID,
                            since: 0,
                            slotId: 'track:bass',
                        },
                    },
                },
            },
        }),
    );
    const owners = [...root.querySelectorAll('.session-track-owner')].map(
        (n) => n.textContent,
    );
    expect(owners).toEqual(['Song', 'Unclaimed']);
});
