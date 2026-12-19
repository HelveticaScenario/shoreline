// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, test, vi } from 'vitest';
import type { TransportSnapshot } from '../../../shared/ipcTypes';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import { setTransport } from '../../app/transportStore';
import { mount } from '../../__tests__/mount';
import { SongTransport } from '../SongTransport';

const PATCH = '/ws/live.sl';

const playing = (state: Partial<SongState> = {}): SongState => ({
    ...STOPPED_SONG,
    cue: { at: 4, bars: 8, label: 'drop-a', line: 3 },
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
    const handlers = { onPlay: vi.fn(), onReveal: vi.fn(), onStop: vi.fn() };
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
});
