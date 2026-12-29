import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DestinationTakenError, moveEntry } from '../moveEntry';

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const read = (...parts: string[]) => fs.readFileSync(at(...parts), 'utf8');

beforeEach(() => {
    root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'move-entry-')),
    );
    fs.writeFileSync(at('a.sl'), 'a');
});

afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { force: true, recursive: true });
});

describe('moveEntry', () => {
    test('moves a file, creating the folder it goes to', async () => {
        await moveEntry(at('a.sl'), at('new', 'a.sl'));
        expect(read('new', 'a.sl')).toBe('a');
        expect(fs.existsSync(at('a.sl'))).toBe(false);
    });

    test('a file already there is never replaced', async () => {
        fs.writeFileSync(at('b.sl'), 'b');
        await expect(moveEntry(at('a.sl'), at('b.sl'))).rejects.toThrow(
            DestinationTakenError,
        );
        expect(read('a.sl')).toBe('a');
        expect(read('b.sl')).toBe('b');
    });

    test('a link and its target of the same name both survive', async () => {
        fs.mkdirSync(at('links'));
        fs.symlinkSync(at('a.sl'), at('links', 'a.sl'));
        await expect(
            moveEntry(at('links', 'a.sl'), at('a.sl')),
        ).rejects.toThrow(DestinationTakenError);
        expect(read('a.sl')).toBe('a');
        expect(read('links', 'a.sl')).toBe('a');
    });

    test('a broken link holds its name', async () => {
        fs.symlinkSync(at('gone'), at('broken.sl'));
        await expect(moveEntry(at('a.sl'), at('broken.sl'))).rejects.toThrow(
            DestinationTakenError,
        );
        expect(fs.readlinkSync(at('broken.sl'))).toBe(at('gone'));
    });

    test('a rename can change only the case of a name', async () => {
        await moveEntry(at('a.sl'), at('A.sl'));
        expect(fs.readdirSync(root)).toEqual(['A.sl']);
    });

    test('a relative link still points at its target after a move', async () => {
        fs.symlinkSync('a.sl', at('link.sl'));
        await moveEntry(at('link.sl'), at('deep', 'er', 'link.sl'));
        expect(read('deep', 'er', 'link.sl')).toBe('a');
        expect(path.isAbsolute(fs.readlinkSync(at('deep/er/link.sl')))).toBe(
            false,
        );
        expect(fs.readdirSync(root).sort()).toEqual(['a.sl', 'deep']);
    });

    test('relative links inside a moved folder still point at their targets', async () => {
        fs.mkdirSync(at('set', 'in'), { recursive: true });
        fs.writeFileSync(at('set', 'x.sl'), 'x');
        fs.symlinkSync('../../a.sl', at('set', 'in', 'out.sl'));
        fs.symlinkSync('../x.sl', at('set', 'in', 'near.sl'));
        await moveEntry(at('set'), at('lib', 'set'));
        expect(read('lib', 'set', 'in', 'out.sl')).toBe('a');
        expect(read('lib', 'set', 'in', 'near.sl')).toBe('x');
        // Windows stores a link's target with backslashes.
        expect(fs.readlinkSync(at('lib/set/in/near.sl'))).toBe(
            path.join('..', 'x.sl'),
        );
        expect(fs.readdirSync(at('lib/set/in')).sort()).toEqual([
            'near.sl',
            'out.sl',
        ]);
    });
});

describe('moveEntry to another drive', () => {
    /** Fails renames out of the source, as one between drives does. */
    const separateDrives = () => {
        const rename = fs.promises.rename;
        vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
            if (String(from) === at('set')) {
                throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
            }
            await rename(from, to);
        });
    };

    beforeEach(() => {
        fs.mkdirSync(at('set'));
        fs.mkdirSync(at('drive'));
        fs.writeFileSync(at('set', 'x.sl'), 'x');
    });

    test('copies the folder and removes the original', async () => {
        separateDrives();
        fs.symlinkSync('../a.sl', at('set', 'link.sl'));
        await moveEntry(at('set'), at('drive', 'set'));
        expect(read('drive', 'set', 'x.sl')).toBe('x');
        expect(read('drive', 'set', 'link.sl')).toBe('a');
        expect(fs.existsSync(at('set'))).toBe(false);
        expect(fs.readdirSync(at('drive'))).toEqual(['set']);
    });

    test('a copy that fails leaves nothing behind and can be tried again', async () => {
        separateDrives();
        const copy = vi
            .spyOn(fs.promises, 'cp')
            .mockImplementationOnce(async (_from, to) => {
                fs.mkdirSync(String(to));
                throw new Error('disk full');
            });
        await expect(moveEntry(at('set'), at('drive', 'set'))).rejects.toThrow(
            'disk full',
        );
        expect(fs.readdirSync(at('drive'))).toEqual([]);
        expect(read('set', 'x.sl')).toBe('x');

        copy.mockRestore();
        await moveEntry(at('set'), at('drive', 'set'));
        expect(read('drive', 'set', 'x.sl')).toBe('x');
    });
});
