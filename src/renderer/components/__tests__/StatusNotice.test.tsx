// @vitest-environment jsdom

import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../StatusNotice.css', () => ({}));

import { StatusNotice, type Notice } from '../StatusNotice';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('a notice goes after a while, and saying it again keeps it up', () => {
    let show!: (message: string) => void;
    function Probe() {
        const [notice, setNotice] = useState<Notice | null>(null);
        show = (message) => setNotice({ message });
        return createElement(StatusNotice, {
            notice,
            onExpire: () => setNotice(null),
        });
    }
    const container = mount(createElement(Probe));
    const shown = () =>
        container.querySelector('[role="status"]')?.textContent ?? null;
    const wait = (ms: number) =>
        act(() => {
            vi.advanceTimersByTime(ms);
        });

    expect(shown()).toBeNull();
    act(() => show('Only the host can save'));
    wait(3_000);
    act(() => show('Only the host can save'));
    wait(3_000);
    expect(shown()).toBe('Only the host can save');
    wait(1_000);
    expect(shown()).toBeNull();
});
