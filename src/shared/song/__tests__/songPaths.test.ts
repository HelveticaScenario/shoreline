import { describe, expect, test } from 'vitest';
import { isSongPath, patchPathsFor, songPathFor } from '../songPaths';

describe('song paths', () => {
    test('a patch’s song replaces its extension', () => {
        expect(songPathFor('/ws/live.sl')).toBe('/ws/live.song.ts');
        expect(songPathFor('/ws/notes.txt')).toBeNull();
    });

    test('a song names the patches it can pair with, each mapping back to it', () => {
        const patches = patchPathsFor('/ws/live.song.ts');
        expect(patches).toContain('/ws/live.sl');
        for (const patch of patches) {
            expect(songPathFor(patch)).toBe('/ws/live.song.ts');
        }
        expect(patchPathsFor('/ws/live.sl')).toEqual([]);
    });

    test('knows a song script by its extension, in any case', () => {
        expect(isSongPath('/ws/live.song.ts')).toBe(true);
        expect(isSongPath('/ws/LIVE.SONG.TS')).toBe(true);
        expect(isSongPath('/ws/live.ts')).toBe(false);
    });
});
