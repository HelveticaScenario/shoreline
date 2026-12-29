import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampPatchVersionSource } from '../../../shared/patchVersionStamp';
import { failOpens, historyFilesIn, startApp } from './historiesFixture';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-away-'));
    fs.writeFileSync(song(), 'A');
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { force: true, recursive: true });
});

const song = () => path.join(root, 'a.sl');
const historyDir = () => path.join(root, '.shoreline', 'history');

/** Plays and saves `texts` in turn in one run of the app. */
async function playAndSave(...texts: string[]) {
    const { play, recorder, save } = startApp(root);
    for (const text of texts) {
        play(song(), text);
        save(song(), text);
    }
    await recorder.flush();
}

describe('a patch whose file Git takes away for a while', () => {
    it('keeps what played meanwhile, when its header names a history nobody has', async () => {
        const cloned = stampPatchVersionSource('A', '1.0.0', 'cloned');
        fs.writeFileSync(song(), cloned);
        const app = startApp(root);
        expect(await app.tree(song())).toBeNull();

        fs.rmSync(song());
        app.play(song(), 'B');
        app.play(song(), 'C');
        await app.recorder.flush();
        fs.writeFileSync(song(), cloned);
        expect(await app.tree(song())).toEqual(['B < -', 'C < B']);
        app.play(song(), 'D');
        const played = ['B < -', 'C < B', 'D < C'];
        expect(await app.tree(song())).toEqual(played);
        await app.recorder.flush();
        expect(await startApp(root).tree(song())).toEqual(played);
        expect(historyFilesIn(root).files).toHaveLength(1);
    });

    it('goes on from what played meanwhile, when its history was away too', async () => {
        await playAndSave('A', 'B');
        const app = startApp(root);
        // Reads which histories there are, and opens none.
        await app.tree(path.join(root, 'other.sl'));

        const away = `${root}-away`;
        fs.renameSync(root, away);
        app.play(song(), 'C');
        await app.recorder.flush();
        fs.renameSync(away, root);
        app.play(song(), 'D');
        expect(await app.tree(song())).toEqual(
            expect.arrayContaining(['A < -', 'B < A', 'C < -', 'D < C']),
        );
    });
});

describe('a history another computer plays into', () => {
    it('goes on from the unsaved code played here while the file stays', async () => {
        const here = startApp(root);
        here.play(song(), 'A');
        here.save(song(), 'A');
        here.play(song(), 'X');
        await here.recorder.flush();

        const there = startApp(root);
        there.play(song(), 'B');
        there.play(song(), 'A');
        await there.recorder.flush();

        expect(await here.access.star(song(), 'X')).toEqual({
            star: 'set',
            unplayed: false,
        });
        here.play(song(), 'Y');
        expect(await here.tree(song())).toEqual([
            'A < -',
            'X* < A',
            'B < A',
            'A < B',
            'Y < X',
        ]);
    });
});

describe('a history whose file cannot be read', () => {
    const failListing = () =>
        vi
            .spyOn(fs.promises, 'readdir')
            .mockRejectedValue(
                Object.assign(new Error('EACCES'), { code: 'EACCES' }),
            );

    it.each(['EACCES', 'EIO'])(
        'fails to show (%s), and what plays is still recorded',
        async (code) => {
            await playAndSave('A');
            const app = startApp(root);
            const readable = failOpens(historyDir(), code);
            await expect(app.access.view(song())).rejects.toThrow(code);

            app.play(song(), 'B');
            await expect(app.access.view(song())).rejects.toThrow(code);
            readable();
            expect(await app.tree(song())).toEqual(
                expect.arrayContaining([
                    'A < -',
                    expect.stringMatching(/^B </),
                ]),
            );
            await app.recorder.flush();
            expect(await startApp(root).tree(song())).toHaveLength(2);
        },
    );

    it('fails to show while it was open before, and shows again after', async () => {
        const app = startApp(root);
        app.play(song(), 'A');
        await app.recorder.flush();
        const other = startApp(root);
        other.play(song(), 'B');
        await other.recorder.flush();

        const readable = failOpens(historyDir(), 'EACCES');
        await expect(app.access.view(song())).rejects.toThrow('EACCES');
        readable();
        expect((await app.access.view(song()))!.rows).toHaveLength(2);
    });

    it('gives its patch no other history while the histories cannot be listed', async () => {
        const before = startApp(root);
        before.play(song(), 'A');
        await before.recorder.flush();
        fs.writeFileSync(song(), 'edited elsewhere');

        const listing = failListing();
        const app = startApp(root);
        await expect(app.access.view(song())).rejects.toThrow('EACCES');
        app.save(song(), 'B');
        listing.mockRestore();
        expect(await app.tree(song())).toEqual(['A < -']);
    });

    it('fails to show while the histories cannot be listed, and records on', async () => {
        const listing = failListing();
        const app = startApp(root);
        await expect(app.access.view(song())).rejects.toThrow('EACCES');
        app.play(song(), 'A');
        await app.recorder.flush();
        listing.mockRestore();
        expect(await startApp(root).tree(song())).toEqual(['A < -']);
    });

    it('shows none for a patch that never played', async () => {
        const app = startApp(root);
        expect(await app.access.view(song())).toBeNull();
    });
});
