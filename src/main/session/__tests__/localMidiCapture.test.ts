import type { DeviceMidiMessage } from '@modular/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalMidiCapture } from '../localMidiCapture';

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

function setup() {
    let pending: DeviceMidiMessage[] = [];
    let onPending: (() => void) | null | undefined = null;
    const sent: DeviceMidiMessage[][] = [];
    const capture = new LocalMidiCapture(
        {
            captureMidi: (callback) => {
                onPending = callback;
                pending = [];
            },
            takeCapturedMidi: () => pending.splice(0),
        },
        (messages) => sent.push(messages),
    );
    const play = (note: number) => {
        pending.push({ data: [0x90, note, 100], device: 'Keystep' });
        if (pending.length === 1) {
            onPending?.();
        }
    };
    return {
        capture,
        isCapturing: () => onPending !== null,
        play,
        sentNotes: () => sent.map((batch) => batch.map(({ data }) => data[1])),
    };
}

it('sends notes that arrive together in one batch, while connected', () => {
    const { capture, isCapturing, play, sentNotes } = setup();
    expect(isCapturing()).toBe(false);
    capture.setConnected(true);
    play(60);
    vi.advanceTimersByTime(1);
    play(64);
    vi.advanceTimersByTime(1);
    play(67);
    vi.advanceTimersByTime(2);
    expect(sentNotes()).toEqual([[60, 64], [67]]);
});

it('keeps what waits when a session that goes on changes', () => {
    const { capture, play, sentNotes } = setup();
    capture.setConnected(true);
    play(60);
    capture.setConnected(true);
    vi.advanceTimersByTime(2);
    expect(sentNotes()).toEqual([[60]]);
});

it('stops capturing, and sends nothing more, when the session ends', () => {
    const { capture, isCapturing, play, sentNotes } = setup();
    capture.setConnected(true);
    play(60);
    capture.setConnected(false);
    vi.advanceTimersByTime(10);
    expect(isCapturing()).toBe(false);
    expect(sentNotes()).toEqual([]);
});
