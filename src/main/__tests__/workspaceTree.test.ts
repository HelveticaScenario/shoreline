import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import { resolveWorkspacePath } from '../workspacePaths';
import { readWorkspaceTree, type WorkspaceTree } from '../workspaceTree';

/** Every file path in a tree. */
function files(entries: FileTreeEntry[]): string[] {
    return entries.flatMap((e) =>
        e.type === 'file' ? [e.path] : files(e.children ?? []),
    );
}

let scratch: string;

beforeAll(() => {
    scratch = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-tree-')),
    );
});

afterAll(() => {
    fs.rmSync(scratch, { force: true, recursive: true });
});

/** A new empty folder under the test's scratch folder. */
function folder(name: string): string {
    const dir = path.join(scratch, name);
    fs.mkdirSync(dir);
    return dir;
}

describe('readWorkspaceTree', () => {
    let root: string;
    let library: string;
    let tree: WorkspaceTree;

    beforeAll(() => {
        root = folder('tree-root');
        library = folder('tree-library');
        fs.writeFileSync(path.join(root, 'song.mjs'), '');
        fs.mkdirSync(path.join(root, 'own'));
        fs.writeFileSync(path.join(root, 'own', 'snare.wav'), '');
        fs.writeFileSync(path.join(library, 'kick.wav'), '');
        fs.mkdirSync(path.join(library, 'loops'));
        fs.writeFileSync(path.join(library, 'loops', 'break.wav'), '');
        fs.symlinkSync(library, path.join(root, 'library'));
        fs.symlinkSync(
            path.join(library, 'kick.wav'),
            path.join(root, 'kick-link.wav'),
        );
        fs.symlinkSync(path.join(root, 'own'), path.join(root, 'own-link'));
        fs.symlinkSync(root, path.join(root, 'own', 'back-to-root'));
        fs.symlinkSync(path.join(root, 'gone'), path.join(root, 'broken.wav'));
        fs.mkdirSync(path.join(root, '.stash'));
        fs.writeFileSync(path.join(root, '.stash', 'hat.wav'), '');
        fs.symlinkSync(path.join(root, '.stash'), path.join(root, 'stash'));
        tree = readWorkspaceTree(root);
    });

    test('lists files through links to files and folders', () => {
        expect(files(tree.entries).sort()).toEqual([
            'kick-link.wav',
            'library/kick.wav',
            'library/loops/break.wav',
            'own-link/snare.wav',
            'own/snare.wav',
            'song.mjs',
            'stash/hat.wav',
        ]);
    });

    test('shows a linked folder as a folder', () => {
        expect(tree.entries.find((e) => e.name === 'library')?.type).toBe(
            'directory',
        );
    });

    test('maps only the linked folders outside the workspace to their links', () => {
        expect([...tree.linkedFolders]).toEqual([[library, 'library']]);
    });

    test('names the linked folders a watch on the workspace cannot see', () => {
        expect([...tree.unwatchedFolders].sort()).toEqual(
            [library, path.join(root, '.stash')].sort(),
        );
    });

    test('names where each broken link points', () => {
        expect([...tree.missingTargets]).toEqual([path.join(root, 'gone')]);
    });
});

describe('readWorkspaceTree with a sibling folder sharing its name', () => {
    test('treats a link to the sibling as a link out of the workspace', () => {
        const root = folder('ws');
        const sibling = folder('ws-evil');
        fs.writeFileSync(path.join(sibling, 'kick.wav'), '');
        fs.symlinkSync(sibling, path.join(root, 'evil'));

        const tree = readWorkspaceTree(root);
        expect([...tree.linkedFolders]).toEqual([[sibling, 'evil']]);
        expect([...tree.unwatchedFolders]).toEqual([sibling]);
    });
});

describe('readWorkspaceTree file types', () => {
    test('lists patches and every loadable asset, and nothing else', () => {
        const root = folder('tree-types');
        for (const name of ['song.js', 'pad.wav', 'logo.png', 'loop.mp4']) {
            fs.writeFileSync(path.join(root, name), '');
        }
        fs.writeFileSync(path.join(root, 'rom1a.SYX'), '');
        fs.writeFileSync(path.join(root, 'notes.txt'), '');

        const types = Object.fromEntries(
            readWorkspaceTree(root).entries.map((e) => [e.name, e.fileType]),
        );
        expect(types).toEqual({
            'logo.png': 'image',
            'loop.mp4': 'video',
            'pad.wav': 'wav',
            'rom1a.SYX': 'syx',
            'song.js': 'patch',
        });
    });
});

describe('readWorkspaceTree folders', () => {
    test('an empty folder is listed, one without the explorer’s files is not', () => {
        const root = folder('tree-empty');
        for (const name of ['drained', 'fresh', 'notes', 'nested']) {
            fs.mkdirSync(path.join(root, name));
        }
        fs.writeFileSync(path.join(root, 'drained', '.DS_Store'), '');
        fs.writeFileSync(path.join(root, 'notes', 'todo.txt'), '');
        fs.mkdirSync(path.join(root, 'nested', 'inner'));

        expect(readWorkspaceTree(root).entries).toEqual([
            expect.objectContaining({ children: [], name: 'drained' }),
            expect.objectContaining({ children: [], name: 'fresh' }),
            expect.objectContaining({
                children: [
                    expect.objectContaining({ children: [], name: 'inner' }),
                ],
                name: 'nested',
            }),
        ]);
    });
});

describe('resolveWorkspacePath through links', () => {
    let root: string;
    let library: string;
    let links: Map<string, string>;

    beforeAll(() => {
        root = folder('paths-root');
        library = folder('paths-library');
        fs.symlinkSync(library, path.join(root, 'library'));
        links = new Map([[library, 'library']]);
    });

    test('names a file in a linked folder through its link', () => {
        expect(
            resolveWorkspacePath(root, path.join(library, 'new.mjs'), links),
        ).toBe(path.join(root, 'library', 'new.mjs'));
    });

    test('still rejects a folder no link leads to', () => {
        expect(
            resolveWorkspacePath(root, path.join(os.tmpdir(), 'x.mjs'), links),
        ).toBeNull();
    });

    test('still rejects a relative path that climbs out', () => {
        expect(
            resolveWorkspacePath(
                root,
                path.join('..', path.basename(library), 'x.mjs'),
                links,
            ),
        ).toBeNull();
    });

    test('rejects a sibling folder whose name starts with the workspace or a linked folder', () => {
        const rootSibling = folder('paths-root-evil');
        const librarySibling = folder('paths-library-evil');
        expect(
            resolveWorkspacePath(root, path.join(rootSibling, 'x.mjs'), links),
        ).toBeNull();
        expect(
            resolveWorkspacePath(
                root,
                path.join(librarySibling, 'x.mjs'),
                links,
            ),
        ).toBeNull();
    });
});
