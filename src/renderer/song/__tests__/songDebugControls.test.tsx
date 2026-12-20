// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import { mount } from '../../__tests__/mount';

const api = vi.hoisted(() => ({
    song: {
        hold: vi.fn(async (): Promise<unknown> => null),
        resume: vi.fn(async (): Promise<unknown> => null),
        step: vi.fn(),
    },
}));
vi.mock('../../electronAPI', () => ({ default: api }));

import { evaluateWhen, contextKeys } from '../../keybindings/contextKey';
import {
    getCommand,
    registerCommand,
    unregisterCommand,
} from '../../keybindings/commands';
import { DEFAULT_KEYMAP } from '../../keybindings/defaultKeymap';
import {
    installKeymap,
    mergeKeymap,
    setWhenEvaluator,
} from '../../keybindings/keymap';
import {
    HOLD_SONG_COMMAND,
    RUN_SONG_FROM_CURSOR_COMMAND,
    SONG_DEBUG_COMMANDS,
    STEP_SONG_COMMAND,
    triggerOfArgs,
} from '../songCommands';
import { useSongDebugCommands } from '../songDebugControls';
import { useSongRefusal } from '../songRefusal';

const PATCH = '/ws/live.sl';

const playing = (state: Partial<SongState> = {}): SongState => ({
    ...STOPPED_SONG,
    cue: { at: 0, bars: 8, label: 'a', launch: false, line: 2 },
    patchPath: PATCH,
    runId: 1,
    startBar: 0,
    status: 'playing',
    ...state,
});

function Debug({ state }: { state: SongState }) {
    useSongDebugCommands(state);
    return <output>{useSongRefusal(PATCH)?.message}</output>;
}

/** Presses `key` (`F6`, `Shift+F6`, `Control+F10`) on the window. */
const press = (key: string) => {
    const parts = key.split('+');
    act(() => {
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                bubbles: true,
                cancelable: true,
                ctrlKey: parts.includes('Control'),
                key: parts.at(-1),
                shiftKey: parts.includes('Shift'),
            }),
        );
    });
};

let disposeKeymap: () => void = () => {};

beforeEach(() => {
    setWhenEvaluator(evaluateWhen);
    disposeKeymap = installKeymap(
        mergeKeymap(DEFAULT_KEYMAP, [], 'other'),
    ).dispose;
});

afterEach(() => {
    disposeKeymap();
    setWhenEvaluator(() => true);
    contextKeys.reset();
    vi.clearAllMocks();
});

describe('triggerOfArgs', () => {
    test("reads a keybinding's trigger, and takes the next bar without one", () => {
        expect(triggerOfArgs({ trigger: 'NextBeat' })).toBe('NextBeat');
        expect(triggerOfArgs(undefined)).toBe('NextBar');
        expect(triggerOfArgs({ trigger: 'soon' })).toBe('NextBar');
        expect(triggerOfArgs('NextBeat')).toBe('NextBar');
    });
});

describe('the song debugger commands', () => {
    test('each has a label, a description and a default key', () => {
        const bound = new Set(
            mergeKeymap(DEFAULT_KEYMAP, [], 'other').map((e) => e.command),
        );
        for (const { description, id, label } of SONG_DEBUG_COMMANDS) {
            expect(label.length, id).toBeGreaterThan(0);
            expect(description.length, id).toBeGreaterThan(0);
            if (id !== 'shoreline.previewSongCue') {
                expect(bound.has(id), id).toBe(true);
            }
        }
    });

    test('are registered in the Song category while mounted', () => {
        mount(<Debug state={playing()} />);
        expect(getCommand(HOLD_SONG_COMMAND)?.metadata).toEqual({
            category: 'Song',
            label: 'Hold Song',
        });
    });

    test('the context keys follow whether the song plays and stands still', () => {
        mount(<Debug state={STOPPED_SONG} />);
        expect(contextKeys.get('songPlaying')).toBe(false);
        mount(<Debug state={playing({ held: true })} />);
        expect(contextKeys.get('songPlaying')).toBe(true);
        expect(contextKeys.get('songHeld')).toBe(true);
        mount(<Debug state={playing({ status: 'ended' })} />);
        expect(contextKeys.get('songPlaying')).toBe(true);
        expect(contextKeys.get('songHeld')).toBe(false);
    });
});

describe('the song debugger keys', () => {
    test('F6 holds a song that moves and resumes a held one, Shift at the next beat', () => {
        mount(<Debug state={playing()} />);
        press('F6');
        press('Shift+F6');
        expect(api.song.hold.mock.calls).toEqual([
            [PATCH, 'NextBar'],
            [PATCH, 'NextBeat'],
        ]);
        expect(api.song.resume).not.toHaveBeenCalled();

        mount(<Debug state={playing({ held: true })} />);
        press('F6');
        press('Shift+F6');
        expect(api.song.resume.mock.calls).toEqual([
            [PATCH, 'NextBar'],
            [PATCH, 'NextBeat'],
        ]);
        expect(api.song.hold).toHaveBeenCalledTimes(2);
    });

    test('F6 again before the hold lands takes it back, and again before a Resume lands takes that back', () => {
        mount(
            <Debug
                state={playing({
                    time: {
                        next: {
                            arranged: 4,
                            holds: 'before',
                            rate: 0,
                            song: 4,
                        },
                        now: { arranged: 0, rate: 1, song: 0 },
                    },
                })}
            />,
        );
        press('F6');
        expect(api.song.resume.mock.calls).toEqual([[PATCH, 'NextBar']]);
        mount(
            <Debug
                state={playing({
                    held: true,
                    time: {
                        next: { arranged: 4, rate: 1, song: 6 },
                        now: { arranged: 4, holds: 'before', rate: 0, song: 4 },
                    },
                })}
            />,
        );
        press('F6');
        expect(api.song.hold.mock.calls).toEqual([[PATCH, 'NextBar']]);
    });

    test("a Hold or Resume the session's host refuses, or that fails, says why", async () => {
        api.song.hold.mockResolvedValue({
            message: "This patch is not in the session's workspace.",
        });
        const root = mount(<Debug state={playing()} />);
        press('F6');
        await act(async () => {});
        expect(root.textContent).toBe(
            "This patch is not in the session's workspace.",
        );
        api.song.resume.mockRejectedValue(new Error('The session ended'));
        mount(<Debug state={playing({ held: true })} />);
        press('F6');
        await act(async () => {});
        expect(root.textContent).toBe('The session ended');
    });

    test('F10 steps, Shift at the next beat, and a refusal is kept for the pane', async () => {
        api.song.step.mockResolvedValue({
            message: 'The song has no cue after this one.',
        });
        const root = mount(<Debug state={playing()} />);
        press('F10');
        press('Shift+F10');
        await act(async () => {});
        expect(api.song.step.mock.calls).toEqual([
            [PATCH, 'NextBar'],
            [PATCH, 'NextBeat'],
        ]);
        expect(root.textContent).toBe('The song has no cue after this one.');
        api.song.step.mockResolvedValue(null);
        press('F10');
        await act(async () => {});
        expect(root.textContent).toBe('');
    });

    test('a stopped song leaves the keys alone', () => {
        mount(<Debug state={STOPPED_SONG} />);
        const event = new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'F10',
        });
        act(() => void window.dispatchEvent(event));
        expect(event.defaultPrevented).toBe(false);
        press('F6');
        expect(api.song.hold).not.toHaveBeenCalled();
        expect(api.song.step).not.toHaveBeenCalled();
    });

    test('Control+F10 runs from the cursor only while the song script has the focus', () => {
        const run = vi.fn();
        registerCommand(RUN_SONG_FROM_CURSOR_COMMAND, run, { label: 'Run' });
        try {
            press('Control+F10');
            expect(run).not.toHaveBeenCalled();
            contextKeys.set('songEditorFocus', true);
            press('Control+F10');
            expect(run).toHaveBeenCalledOnce();
        } finally {
            unregisterCommand(RUN_SONG_FROM_CURSOR_COMMAND);
        }
    });

    test('Step reaches the song from the palette too', async () => {
        api.song.step.mockResolvedValue(null);
        mount(<Debug state={playing()} />);
        await act(async () => {
            await getCommand(STEP_SONG_COMMAND)!.handler();
        });
        expect(api.song.step).toHaveBeenCalledWith(PATCH, 'NextBar');
    });
});
