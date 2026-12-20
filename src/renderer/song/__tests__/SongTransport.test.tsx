// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, test, vi } from 'vitest';
import type { TransportSnapshot } from '../../../shared/ipcTypes';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import { setTransport } from '../../app/transportStore';
import { mount } from '../../__tests__/mount';
import { canStep, SongTransport } from '../SongTransport';

const PATCH = '/ws/live.sl';

const NEXT = { at: 12, bars: 8, label: 'drop-b', line: 4, launch: false };

const shiftClick = (element: Element) =>
    element.dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
    );

const playing = (state: Partial<SongState> = {}): SongState => ({
    ...STOPPED_SONG,
    cue: { at: 4, bars: 8, label: 'drop-a', line: 3, launch: false },
    owned: ['bass'],
    patchPath: PATCH,
    startBar: 10,
    status: 'playing',
    ...state,
});

function show(
    state: SongState,
    refusal: Parameters<typeof SongTransport>[0]['refusal'] = null,
) {
    const handlers = {
        onHold: vi.fn(),
        onPlay: vi.fn(),
        onResume: vi.fn(),
        onReveal: vi.fn(),
        onStep: vi.fn(),
        onStop: vi.fn(),
    };
    const root = mount(
        <SongTransport
            {...handlers}
            patchPath={PATCH}
            refusal={refusal}
            state={state}
        />,
    );
    const q = <T extends Element>(selector: string) =>
        root.querySelector<T & HTMLElement>(selector);
    return { handlers, q, root };
}

describe('SongTransport', () => {
    test('a stopped song offers Play, and Stop does nothing', () => {
        const { handlers, q } = show(STOPPED_SONG);
        expect(q('.song-play')!.textContent).toBe('Play');
        expect(q<HTMLButtonElement>('.song-stop')!.disabled).toBe(true);
        expect(q('.song-status')!.textContent).toBe('Stopped');
        q('.song-play')!.click();
        expect(handlers.onPlay).toHaveBeenCalledOnce();
    });

    test('while the song plays this patch, Play reloads and Stop stops at the next bar or beat', () => {
        setTransport(null);
        const { handlers, q } = show(playing());
        expect(q('.song-play')!.textContent).toBe('Reload');
        expect(q('.song-status')!.textContent).toBe('Playing');
        q('.song-stop')!.click();
        q('.song-stop')!.dispatchEvent(
            new MouseEvent('click', { bubbles: true, shiftKey: true }),
        );
        expect(handlers.onStop.mock.calls).toEqual([['NextBar'], ['NextBeat']]);
    });

    test('shows the cue and how far into it the transport is', () => {
        setTransport(null);
        const { q } = show(playing());
        expect(q('.song-cue')!.textContent).toBe('drop-a');
        act(() =>
            setTransport({
                bar: 18,
                barPhase: 0.5,
                sessionBar: 0,
                sessionClockActive: false,
            } as TransportSnapshot),
        );
        expect(q('.song-cue')!.textContent).toBe('drop-a · bar 5 / 8');
    });

    test('a song of another patch reads as playing there, and this pane cannot stop it', () => {
        const { q } = show(playing({ patchPath: '/ws/other.sl' }));
        expect(q('.song-status')!.textContent).toBe('Playing other.sl');
        expect(q('.song-play')!.textContent).toBe('Play');
        expect(q<HTMLButtonElement>('.song-stop')!.disabled).toBe(true);
        expect(q('.song-cue')).toBeNull();
    });

    test('an error links to its line', () => {
        const { handlers, q } = show(
            playing({
                error: { line: 7, message: 'bars must be positive' },
                status: 'error',
            }),
        );
        expect(q('.song-status')!.textContent).toBe('Stopped by an error');
        expect(q('.song-message')!.textContent).toBe(
            'bars must be positive (line 7)',
        );
        q('.song-line')!.click();
        expect(handlers.onReveal).toHaveBeenCalledWith(7);
    });

    test('a refused Play shows why, even while stopped', () => {
        const { q } = show(STOPPED_SONG, {
            message: 'The script has no arrange()',
        });
        expect(q('.song-message')!.textContent).toBe(
            'The script has no arrange()',
        );
    });

    test('a refused cue and the problems list each link to their line', () => {
        const { handlers, root } = show(
            playing({
                cue: {
                    at: 0,
                    bars: 4,
                    error: 'Track bass is missing',
                    label: 'intro',
                    launch: false,
                    line: 2,
                },
                problems: [
                    { line: 5, message: 'No scene by that name', ref: 'outro' },
                ],
            }),
        );
        expect(root.querySelector('ul[aria-label=Problems]')!.textContent).toBe(
            'line 5 outro: No scene by that name',
        );
        const lines = [...root.querySelectorAll<HTMLElement>('.song-line')];
        lines.forEach((line) => line.click());
        expect(handlers.onReveal.mock.calls).toEqual([[2], [5]]);
    });

    test('a stopped song, or one of another patch, cannot be held or stepped', () => {
        for (const state of [
            STOPPED_SONG,
            playing({ patchPath: '/ws/other.sl' }),
        ]) {
            const { q } = show(state);
            expect(q<HTMLButtonElement>('.song-hold')!.disabled).toBe(true);
            expect(q<HTMLButtonElement>('.song-step')!.disabled).toBe(true);
        }
    });

    test('Hold holds at the next bar or beat, and reads Resume while held', () => {
        const { handlers, q } = show(playing());
        const hold = q<HTMLButtonElement>('.song-hold')!;
        expect(hold.textContent).toBe('Hold');
        expect(hold.getAttribute('aria-pressed')).toBe('false');
        hold.click();
        shiftClick(hold);
        expect(handlers.onHold.mock.calls).toEqual([['NextBar'], ['NextBeat']]);
        expect(handlers.onResume).not.toHaveBeenCalled();

        const held = show(playing({ held: true }));
        const resume = held.q<HTMLButtonElement>('.song-hold')!;
        expect(resume.textContent).toBe('Resume');
        expect(resume.getAttribute('aria-pressed')).toBe('true');
        expect(held.q('.song-status')!.textContent).toBe('Held');
        resume.click();
        shiftClick(resume);
        expect(held.handlers.onResume.mock.calls).toEqual([
            ['NextBar'],
            ['NextBeat'],
        ]);
        expect(held.handlers.onHold).not.toHaveBeenCalled();
    });

    test('reads Resume while a hold waits for its bar, so a second click takes it back, the status still Playing', () => {
        const { handlers, q } = show(
            playing({
                time: {
                    next: { arranged: 4, holds: 'before', rate: 0, song: 4 },
                    now: { arranged: 0, rate: 1, song: 0 },
                },
            }),
        );
        const hold = q<HTMLButtonElement>('.song-hold')!;
        expect(hold.textContent).toBe('Resume');
        expect(q('.song-status')!.textContent).toBe('Playing');
        hold.click();
        expect(handlers.onResume.mock.calls).toEqual([['NextBar']]);
        expect(handlers.onHold).not.toHaveBeenCalled();
    });

    test('Step steps at the next bar or beat', () => {
        const { handlers, q } = show(playing({ held: true, next: NEXT }));
        const step = q<HTMLButtonElement>('.song-step')!;
        expect(step.disabled).toBe(false);
        step.click();
        shiftClick(step);
        expect(handlers.onStep.mock.calls).toEqual([['NextBar'], ['NextBeat']]);
    });

    test('Step is disabled once the arrangement has nothing after the cue that plays', () => {
        expect(canStep(playing())).toBe(true);
        expect(canStep(playing({ next: NEXT, status: 'ended' }))).toBe(true);
        expect(canStep(playing({ status: 'ended' }))).toBe(false);
        expect(canStep(playing({ status: 'error' }))).toBe(false);
        const { q } = show(playing({ held: true, status: 'ended' }));
        expect(q<HTMLButtonElement>('.song-step')!.disabled).toBe(true);
        expect(q('.song-status')!.textContent).toBe('Held');
    });

    test('a refused Step shows why', () => {
        const { q } = show(playing(), {
            message: 'The song has no cue after this one.',
        });
        expect(q('.song-message')!.textContent).toBe(
            'The song has no cue after this one.',
        );
    });
});
