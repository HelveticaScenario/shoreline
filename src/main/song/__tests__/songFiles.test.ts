import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { moveSongWith } from '../songFiles';

let dir: string;
const at = (name: string) => path.join(dir, name);
const move = (from: string, to: string) => fs.renameSync(from, to);

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'song-files-'));
    fs.writeFileSync(at('live.sl'), 'patch');
    fs.writeFileSync(at('live.song.ts'), 'song');
});
afterEach(() => fs.rmSync(dir, { force: true, recursive: true }));

describe('moveSongWith', () => {
    test('moves a patch’s song beside its new name', () => {
        move(at('live.sl'), at('set.sl'));
        moveSongWith(at('live.sl'), at('set.sl'), move);
        expect(fs.readFileSync(at('set.song.ts'), 'utf8')).toBe('song');
        expect(fs.existsSync(at('live.song.ts'))).toBe(false);
    });

    test('leaves a song that would land on another file', () => {
        fs.writeFileSync(at('set.song.ts'), 'other');
        moveSongWith(at('live.sl'), at('set.sl'), move);
        expect(fs.readFileSync(at('set.song.ts'), 'utf8')).toBe('other');
        expect(fs.readFileSync(at('live.song.ts'), 'utf8')).toBe('song');
    });

    test('does nothing for a patch without a song, or a file that is no patch', () => {
        const spy = vi.fn(move);
        moveSongWith(at('solo.sl'), at('duo.sl'), spy);
        moveSongWith(at('notes.txt'), at('more.txt'), spy);
        expect(spy).not.toHaveBeenCalled();
    });

    test('a move that fails leaves the song where it was', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        moveSongWith(at('live.sl'), at('set.sl'), () => {
            throw new Error('EBUSY');
        });
        expect(fs.existsSync(at('live.song.ts'))).toBe(true);
        expect(error).toHaveBeenCalledOnce();
        error.mockRestore();
    });
});
