// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { executeCommand, getCommand } from '../../keybindings/commands';
import { SongButton } from '../SongButton';
import {
    OPEN_SONG_COMMAND,
    RUN_SONG_COMMAND,
    songTargetOf,
    useSongCommands,
} from '../songCommands';
import { setSongPaneOpen } from '../songPaneStore';

afterEach(() => localStorage.clear());

describe('songTargetOf', () => {
    test('a saved patch in the workspace has a song beside it', () => {
        expect(songTargetOf({ filePath: '/ws/live.sl', kind: 'file' })).toEqual(
            {
                patchPath: '/ws/live.sl',
                songPath: '/ws/live.song.ts',
            },
        );
    });

    test.each([
        [
            { kind: 'untitled' as const },
            'Save this patch first to give it a song',
        ],
        [{ kind: 'none' as const }, 'Open a patch to give it a song'],
        [
            { kind: 'outside' as const },
            'Only patches in the workspace folder have a song',
        ],
        [
            { filePath: '/ws/notes.txt', kind: 'file' as const },
            'Only a patch has a song',
        ],
    ])('%o has no song', (target, reason) => {
        expect(songTargetOf(target)).toEqual({ patchPath: null, reason });
    });
});

describe('SongButton', () => {
    test('is disabled for an untitled patch, saying to save it first', () => {
        const button = mount(
            <SongButton
                className="b"
                target={songTargetOf({ kind: 'untitled' })}
            />,
        ).querySelector('button')!;
        expect(button.disabled).toBe(true);
        expect(button.title).toBe('Save this patch first to give it a song');
    });

    test('opens and closes the song pane of its patch', () => {
        const target = songTargetOf({ filePath: '/ws/live.sl', kind: 'file' });
        const button = mount(
            <SongButton className="b" target={target} />,
        ).querySelector('button')!;
        expect(button.getAttribute('aria-pressed')).toBe('false');
        act(() => button.click());
        expect(button.getAttribute('aria-pressed')).toBe('true');
        act(() => setSongPaneOpen('/ws/live.sl', false));
        expect(button.getAttribute('aria-pressed')).toBe('false');
    });
});

describe('useSongCommands', () => {
    function Commands(props: { run: () => void; open?: () => void }) {
        useSongCommands({
            [RUN_SONG_COMMAND]: props.run,
            ...(props.open ? { [OPEN_SONG_COMMAND]: props.open } : {}),
        });
        return null;
    }

    test('registers its commands while mounted, each running the latest handler', () => {
        const first = vi.fn();
        const latest = vi.fn();
        mount(<Commands run={first} />);
        expect(getCommand(RUN_SONG_COMMAND)?.metadata?.category).toBe('Song');
        expect(getCommand(OPEN_SONG_COMMAND)).toBeUndefined();
        mount(<Commands run={latest} />);
        act(() => void executeCommand(RUN_SONG_COMMAND));
        expect(first).not.toHaveBeenCalled();
        expect(latest).toHaveBeenCalledOnce();
    });

    test('unregisters a command its caller stops handling', () => {
        const open = vi.fn();
        mount(<Commands open={open} run={vi.fn()} />);
        expect(getCommand(OPEN_SONG_COMMAND)).toBeDefined();
        mount(<Commands run={vi.fn()} />);
        expect(getCommand(OPEN_SONG_COMMAND)).toBeUndefined();
        expect(getCommand(RUN_SONG_COMMAND)).toBeDefined();
    });
});
