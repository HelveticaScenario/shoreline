import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostFileStore } from '../hostFileStore';
import { WorkspaceDocStore } from '../workspaceDoc';
import { makeBridge } from './sessionPeerDocs';

let root: string | null = null;

afterEach(() => {
    if (root) {
        fs.rmSync(root, { force: true, recursive: true });
        root = null;
    }
});

/** A host's file store over a fresh workspace holding `files`, by path. */
function storeOver(files: Record<string, string>) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-rename-'));
    for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content);
    }
    const docs = new WorkspaceDocStore({
        onNetworkUpdate: () => {},
        onRendererUpdate: () => {},
    });
    const renames: [string, string][] = [];
    const onPathRenamed = vi.fn();
    const bridge = makeBridge({ onPathRenamed });
    const store = new HostFileStore({
        bridge,
        docs,
        isDisposed: () => false,
        onFileSaved: () => {},
        onPathDeleted: () => {},
        onPathRenamed: (from, to) => renames.push([from, to]),
        onWorkspaceRefreshed: () => {},
        rebuildAssetManifest: async () => [],
        workspaceRoot: root,
    });
    const exists = (rel: string) => fs.existsSync(path.join(root!, rel));
    return { docs, exists, onPathRenamed, renames, store };
}

describe("a session's rename", () => {
    it("moves a patch's song script with it, doc and all", async () => {
        const { docs, exists, onPathRenamed, renames, store } = storeOver({
            'a.sl': 'patch',
            'a.song.ts': 'song',
        });
        docs.ensureDoc('a.song.ts', 'song, edited');
        await store.renamePath('a.sl', 'beats/b.sl');
        expect(exists('beats/b.sl')).toBe(true);
        expect(exists('beats/b.song.ts')).toBe(true);
        expect(exists('a.song.ts')).toBe(false);
        expect(docs.getContent('beats/b.song.ts')).toBe('song, edited');
        expect(renames).toEqual([
            ['a.sl', 'beats/b.sl'],
            ['a.song.ts', 'beats/b.song.ts'],
        ]);
        expect(onPathRenamed.mock.calls).toEqual([
            [{ newPath: 'beats/b.sl', oldPath: 'a.sl' }],
            [{ newPath: 'beats/b.song.ts', oldPath: 'a.song.ts' }],
        ]);
    });

    it('leaves a script alone where a file already holds its new place, and a patch without one', async () => {
        const { exists, renames, store } = storeOver({
            'a.sl': 'patch',
            'a.song.ts': 'song',
            'b.song.ts': 'another song',
            'c.sl': 'patch',
        });
        await store.renamePath('a.sl', 'b.sl');
        expect(exists('a.song.ts')).toBe(true);
        await store.renamePath('c.sl', 'd.sl');
        expect(renames).toEqual([
            ['a.sl', 'b.sl'],
            ['c.sl', 'd.sl'],
        ]);
    });
});
