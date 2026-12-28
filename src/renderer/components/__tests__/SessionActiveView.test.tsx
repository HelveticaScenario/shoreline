// @vitest-environment jsdom

import { createElement } from 'react';
import { describe, expect, test, vi } from 'vitest';
import type {
    RoomAnnounceState,
    SessionSnapshot,
} from '../../../shared/sessionTypes';
import { mount } from '../../__tests__/mount';

vi.mock('../SessionActiveView.css', () => ({}));

import { SessionActiveView } from '../SessionActiveView';

function show(roomAnnounce: RoomAnnounceState): HTMLElement {
    const snapshot: SessionSnapshot = {
        clockOffsetMs: 0,
        fileTree: [],
        hostName: 'Alice',
        peers: [],
        role: 'host',
        roomAnnounce,
        roomCode: 'reef-tide-a1b2c3d4',
        selfId: 'host',
        selfName: 'Alice',
        status: 'connected',
        workspaceRoot: '/ws',
    };
    return mount(
        createElement(SessionActiveView, {
            copied: false,
            displayName: 'Alice',
            leaving: false,
            onApproveJoin: async () => {},
            onCommitName: () => {},
            onCopyRoom: () => {},
            onDenyJoin: async () => {},
            onLeave: () => {},
            onNameChange: () => {},
            onRerollName: () => {},
            snapshot,
        }),
    );
}

describe('a hosted room', () => {
    test.each([
        ['announcing', /Opening the room/, null],
        ['announced', null, null],
        ['failed', null, /could not reach the network/],
    ] as const)('shows its code while %s', (state, status, alert) => {
        const container = show(state);
        expect(
            container.querySelector('[aria-label^="Copy room code"]')
                ?.textContent,
        ).toContain('reef-tide-a1b2c3d4');
        for (const [role, text] of [
            ['status', status],
            ['alert', alert],
        ] as const) {
            const shown = container.querySelector(`[role="${role}"]`);
            if (text) {
                expect(shown?.textContent).toMatch(text);
            } else {
                expect(shown).toBeNull();
            }
        }
    });
});
