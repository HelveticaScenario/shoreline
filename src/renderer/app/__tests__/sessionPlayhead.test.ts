import { beforeEach, expect, test } from 'vitest';
import { SessionPlayhead } from '../sessionPlayhead';

const HOST = true;
const GUEST = false;
let playhead: SessionPlayhead;
beforeEach(() => {
    playhead = new SessionPlayhead();
});

test('is at the last run the engine took', () => {
    playhead.received('room', 1);
    playhead.applied(1);
    playhead.received('room', 2);
    expect(playhead.isAt(1, GUEST)).toBe(true);
    playhead.applied(2);
    expect(playhead.isAt(1, GUEST)).toBe(false);
    expect(playhead.isAt(2, GUEST)).toBe(true);
});

test('takes a run only a host never got as what it already played', () => {
    playhead.received('room', 2);
    expect(playhead.isAt(1, HOST)).toBe(true);
    expect(playhead.isAt(1, GUEST)).toBe(false);
    expect(playhead.isAt(2, HOST)).toBe(false);
});

test('is at no run once another patch plays', () => {
    playhead.received('room', 1);
    playhead.applied(1);
    playhead.applied(undefined);
    expect(playhead.isAt(1, GUEST)).toBe(false);
});

test('tells the runs of one session from those of the next', () => {
    playhead.received('room', 1);
    playhead.applied(1);
    playhead.received('other room', 2);
    expect(playhead.isAt(1, GUEST)).toBe(false);
});
