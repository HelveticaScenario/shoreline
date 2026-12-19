// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { act } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

vi.mock('../AuditionChip.css', () => ({}));

import { AuditionChip } from '../AuditionChip';
import { registerAuditionHandlers } from '../auditionActions';
import {
    type AuditionState,
    auditionStore,
    IDLE_AUDITION,
} from '../auditionState';

const INTRO = { by: 'Ana', label: 'intro', nodeId: 'u1' };
const handlers = { audition: vi.fn(), back: vi.fn() };
registerAuditionHandlers(handlers);

const plays = (state: Partial<AuditionState>) =>
    act(() => auditionStore.set({ ...IDLE_AUDITION, ...state }));
const chip = (container: HTMLElement) =>
    container.querySelector('.audition-chip') as HTMLElement | null;
const back = (container: HTMLElement) =>
    container.querySelector('.audition-chip-back') as HTMLButtonElement;

beforeEach(() => {
    handlers.back.mockClear();
    auditionStore.set(IDLE_AUDITION);
});

describe('the audition chip', () => {
    test('shows nothing while the buffer or nothing plays', () => {
        const container = mount(<AuditionChip />);
        expect(chip(container)).toBeNull();
        plays({ sounding: 'buffer' });
        expect(chip(container)).toBeNull();
    });

    test('names what is auditioned and who launched it', () => {
        const container = mount(<AuditionChip />);
        plays({ sounding: INTRO });
        expect(chip(container)?.textContent).toContain('intro');
        expect(chip(container)?.textContent).toContain('· Ana');
        expect(chip(container)?.dataset.queued).toBeUndefined();
    });

    test('pulses while the audition waits for its bar, then holds', () => {
        const container = mount(<AuditionChip />);
        plays({ queued: INTRO, sounding: 'buffer' });
        expect(chip(container)?.dataset.queued).toBe('true');
        plays({ sounding: INTRO });
        expect(chip(container)?.dataset.queued).toBeUndefined();
    });

    test('Back returns at the next bar, Shift at the next beat', () => {
        const container = mount(<AuditionChip />);
        plays({ sounding: INTRO });
        act(() => back(container).click());
        expect(handlers.back).toHaveBeenLastCalledWith('NextBar');
        act(() => {
            back(container).dispatchEvent(
                new MouseEvent('click', { bubbles: true, shiftKey: true }),
            );
        });
        expect(handlers.back).toHaveBeenLastCalledWith('NextBeat');
    });

    test('Back pulses while it waits, and the chip goes once it lands', () => {
        const container = mount(<AuditionChip />);
        plays({ queued: 'buffer', sounding: INTRO });
        expect(back(container).dataset.queued).toBe('true');
        plays({ sounding: 'buffer' });
        expect(chip(container)).toBeNull();
    });

    test('holds still under reduced motion', () => {
        const css = readFileSync(
            path.resolve(import.meta.dirname, '../AuditionChip.css'),
            'utf8',
        );
        const reduced = css.slice(css.indexOf('prefers-reduced-motion'));
        expect(reduced).toContain('.audition-chip[data-queued]');
        expect(reduced).toContain('animation: none');
    });
});
