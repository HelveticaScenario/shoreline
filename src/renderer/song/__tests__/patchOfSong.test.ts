// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import type { FileTreeEntry } from '../../../shared/ipcTypes';

vi.mock('../song.css', () => ({}));
vi.mock('../SongPane.css', () => ({}));

import { patchOfSong } from '../useSong';

const file = (path: string): FileTreeEntry => ({
    name: path.split('/').at(-1)!,
    path,
    type: 'file',
});

describe('patchOfSong', () => {
    const tree: FileTreeEntry[] = [
        file('live.sl'),
        file('live.song.ts'),
        {
            children: [file('sets/one.js'), file('sets/one.song.ts')],
            name: 'sets',
            path: 'sets',
            type: 'directory',
        },
    ];

    test('finds the patch a song pairs with, in any folder', () => {
        expect(patchOfSong('live.song.ts', tree)).toBe('live.sl');
        expect(patchOfSong('sets/one.song.ts', tree)).toBe('sets/one.js');
    });

    test('a song without its patch, or another file, pairs with none', () => {
        expect(patchOfSong('gone.song.ts', tree)).toBeNull();
        expect(patchOfSong('live.sl', tree)).toBeNull();
    });
});
