// @vitest-environment jsdom

import { act, createElement } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../NoticeCard.css', () => ({}));
vi.mock('../SessionCloseRequests.css', () => ({}));

import { SessionCloseRequests } from '../SessionCloseRequests';

const answers = { onDecline: vi.fn(), onDiscard: vi.fn(), onSave: vi.fn() };
const SONG = { names: ['Ada', 'Sam'], path: 'sets/song.sl' };
const UNTITLED = { names: ['Sam'], path: 'untitled:2' };

const cards = (requests: (typeof SONG)[]) => [
    ...mount(
        createElement(SessionCloseRequests, { ...answers, requests }),
    ).querySelectorAll<HTMLElement>('[role="alertdialog"]'),
];

test('each tab says who asked to close it', () => {
    expect(cards([]).length).toBe(0);
    const [song, untitled] = cards([SONG, UNTITLED]);
    expect(song.textContent).toContain('Ada and Sam asked to close song.sl');
    expect(untitled.textContent).toContain('Sam asked to close untitled-2');
});

test.each([
    ['Save', answers.onSave],
    ["Don't Save", answers.onDiscard],
    ['Cancel', answers.onDecline],
])('%s answers for its own tab alone', (label, answer) => {
    vi.clearAllMocks();
    const button = [...cards([SONG, UNTITLED])[1].querySelectorAll('button')];
    act(() => button.find((b) => b.textContent === label)!.click());
    expect(answer).toHaveBeenCalledExactlyOnceWith('untitled:2');
    for (const other of Object.values(answers)) {
        expect(other).toHaveBeenCalledTimes(other === answer ? 1 : 0);
    }
});
