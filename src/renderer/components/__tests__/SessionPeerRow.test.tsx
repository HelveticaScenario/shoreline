// @vitest-environment jsdom

/** Following and jumping from the list of participants, and the pill that says
 *  who is followed. */

import { act, createElement, Fragment } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../../electronAPI', () => ({ default: {} }));

import type { SessionPeer } from '../../../shared/sessionTypes';
import { getPeerTarget, releasePeer } from '../../session/peerFollow';
import {
    clearSessionCursors,
    updateSessionPeerCursor,
} from '../../session/sessionBridge';
import { FollowIndicator } from '../FollowIndicator';
import { SessionPeerRow } from '../SessionPeerRow';

const [me, ana] = ['Me', 'Ana'].map((name): SessionPeer => ({
    color: '#ffffff',
    id: name.toLowerCase(),
    name,
    role: 'guest',
}));

let container: HTMLElement;

beforeEach(() => {
    container = mount(
        createElement(
            Fragment,
            null,
            createElement(SessionPeerRow, { isSelf: true, peer: me }),
            createElement(SessionPeerRow, { isSelf: false, peer: ana }),
            createElement(FollowIndicator, { peers: [me, ana] }),
        ),
    );
});

afterEach(() =>
    act(() => {
        releasePeer();
        clearSessionCursors();
    }),
);

const find = <E extends HTMLElement>(selector: string) =>
    container.querySelector<E>(selector);
const eye = () => find('[aria-label="Follow Ana"]')!;
const pill = () => find('.follow-indicator');
const row = () => find<HTMLButtonElement>('.session-peer-jump')!;
const click = (button: HTMLElement) => act(() => button.click());

test('the eye follows, and stops', () => {
    expect(eye().getAttribute('aria-pressed')).toBe('false');
    click(eye());
    expect(getPeerTarget()).toEqual({ mode: 'follow', peerId: 'ana' });
    expect(eye().getAttribute('aria-pressed')).toBe('true');
    click(eye());
    expect(getPeerTarget()).toBeNull();
    expect(eye().getAttribute('aria-pressed')).toBe('false');
});

test('the pill names who is followed, and stops', () => {
    expect(pill()).toBeNull();
    click(eye());
    expect(pill()?.textContent).toBe('Following Ana');
    click(pill()!);
    expect(getPeerTarget()).toBeNull();
    expect(pill()).toBeNull();
});

test('a row jumps once its peer has a cursor', () => {
    expect(row().disabled).toBe(true);
    act(() =>
        updateSessionPeerCursor('ana', {
            column: 1,
            filePath: 'a.sl',
            lineNumber: 1,
        }),
    );
    expect(row().disabled).toBe(false);
    click(row());
    expect(getPeerTarget()).toEqual({ mode: 'jump', peerId: 'ana' });
    expect(pill()).toBeNull();
});

test("the user's own row does nothing", () => {
    const own = container.querySelector('.session-peer-row')!;
    expect(own.textContent).toContain('(you)');
    expect(own.querySelector('button')).toBeNull();
});
