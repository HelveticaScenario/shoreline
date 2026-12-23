// @vitest-environment jsdom

/**
 * Invariant: the crash dialog stays up until the audio thread runs again, says
 * why a restart failed, and gives focus back to the editor when it closes.
 */

import { act } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../__tests__/mount';
import { AudioPanicDialog } from './AudioPanicDialog';

const synthesizer = vi.hoisted(() => ({
    isAudioThreadPanicked: vi.fn<() => Promise<boolean>>(),
    panicLogDir: vi.fn<() => Promise<string>>(),
    restartAudio: vi.fn<() => Promise<void>>(),
}));

vi.mock('../electronAPI', () => ({ default: { synthesizer } }));

const dialog = () => document.querySelector('[role="alertdialog"]');
const restartButton = () =>
    document.querySelector<HTMLButtonElement>('.ui-dialog-footer button')!;

/** Shows an editor with focus, and the crash dialog that takes it. */
async function crash(): Promise<HTMLElement> {
    const container = mount(
        <>
            <textarea />
            <AudioPanicDialog />
        </>,
    );
    const editor = container.querySelector('textarea')!;
    editor.focus();
    await vi.waitFor(() =>
        expect(document.activeElement).toBe(restartButton()),
    );
    return editor;
}

beforeEach(() => {
    synthesizer.isAudioThreadPanicked.mockReset().mockResolvedValue(true);
    synthesizer.panicLogDir.mockReset().mockResolvedValue('/logs');
    synthesizer.restartAudio.mockReset().mockResolvedValue();
});

describe('AudioPanicDialog', () => {
    test('restarts the audio engine, closes and returns focus', async () => {
        const editor = await crash();
        let finish = () => {};
        synthesizer.restartAudio.mockReturnValue(
            new Promise((resolve) => (finish = resolve)),
        );

        act(() => restartButton().click());
        expect(restartButton().disabled).toBe(true);
        expect(restartButton().textContent).toBe('Restarting…');

        synthesizer.isAudioThreadPanicked.mockResolvedValue(false);
        await act(async () => finish());
        await vi.waitFor(() => expect(dialog()).toBeNull());
        await vi.waitFor(() => expect(document.activeElement).toBe(editor));
        expect(synthesizer.restartAudio).toHaveBeenCalledTimes(1);
    });

    test('says why a restart failed and allows another try', async () => {
        await crash();
        synthesizer.restartAudio.mockRejectedValueOnce(
            new Error('device is gone'),
        );
        await act(async () => restartButton().click());
        expect(dialog()?.textContent).toContain(
            'Restart failed: device is gone',
        );
        expect(restartButton().disabled).toBe(false);

        await act(async () => restartButton().click());
        expect(dialog()?.textContent).not.toContain('Restart failed');
        expect(synthesizer.restartAudio).toHaveBeenCalledTimes(2);
    });

    test('stays up while the audio thread is still down after a restart', async () => {
        await crash();
        await act(async () => restartButton().click());
        expect(dialog()).not.toBeNull();
        expect(restartButton().textContent).toBe('Restart Audio');
    });
});
