import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryRecorder } from '../historyRecorder';
import { HistoryStore } from '../historyStore';
import { historiesOf, startApp } from './historiesFixture';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-races-'));
    fs.mkdirSync(path.join(root, 'songs'));
    fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(440)');
    fs.writeFileSync(patch('songs/b.sl'), 'b: $saw(110)');
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

const patch = (rel: string) => path.join(root, ...rel.split('/'));

describe('files moved and saved while the histories are still being read', () => {
    const A = () => patch('songs/a.sl');
    const LEAD = () => patch('songs/lead.sl');

    /** Holds every read of the history folder until the function it returns is called. */
    function holdScans(): () => void {
        let release = () => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const readdir = fs.promises.readdir;
        const spy = vi.spyOn(fs.promises, 'readdir').mockImplementation((async (
            ...args: Parameters<typeof readdir>
        ) => {
            await held;
            return readdir(...args);
        }) as typeof readdir);
        return () => {
            spy.mockRestore();
            release();
        };
    }

    /** What the patch at `file` has played, as the app reads it now and once it starts again. */
    async function sourcesOf(recorder: HistoryRecorder, file: string) {
        await recorder.flush();
        const { fold } = (await recorder.read(file))!;
        const reopened = (await new HistoryStore(root).read(file))!;
        expect([...reopened.fold.updates.keys()]).toEqual([
            ...fold.updates.keys(),
        ]);
        return [...fold.updates.values()].map(({ src }) => src);
    }

    it('keeps a first play whose file is renamed', async () => {
        const release = holdScans();
        const { move, play, recorder } = startApp(root);
        play(A(), 'one');
        move(A(), LEAD());
        play(LEAD(), 'two');
        release();
        expect(await sourcesOf(recorder, LEAD())).toEqual(['one', 'two']);
    });

    it('finds the history of a file renamed outside the app, played and renamed again', async () => {
        const before = startApp(root);
        before.play(A(), 'one');
        await before.recorder.flush();
        before.save(A(), 'one');
        fs.renameSync(A(), LEAD());

        const release = holdScans();
        const { move, play, recorder } = startApp(root);
        play(LEAD(), 'two');
        move(LEAD(), patch('songs/new.sl'));
        release();
        expect(await sourcesOf(recorder, patch('songs/new.sl'))).toEqual([
            'one',
            'two',
        ]);
    });

    it('keeps the first play of a file that is gone until it is saved', async () => {
        fs.rmSync(A());
        const { play, recorder, save } = startApp(root);
        await recorder.read(A());
        const release = holdScans();
        play(A(), 'one');
        // The play has looked for the file by now.
        await new Promise((resolve) => setImmediate(resolve));
        save(A(), 'one');
        play(A(), 'two');
        release();
        expect(await sourcesOf(recorder, A())).toEqual(['one', 'two']);
    });

    it('keeps what an untitled buffer played when its file is saved and renamed', async () => {
        const release = holdScans();
        const { move, play, recorder, save } = startApp(root);
        play('untitled-1', 'one');
        save(LEAD(), 'one', 'untitled-1');
        move(LEAD(), patch('songs/new.sl'));
        play(patch('songs/new.sl'), 'two');
        release();
        expect(await sourcesOf(recorder, patch('songs/new.sl'))).toEqual([
            'one',
            'two',
        ]);
    });

    it('gives each of two buffers saved to one path its own history', async () => {
        const release = holdScans();
        const { play, recorder, save } = startApp(root);
        play('untitled-1', 'one');
        play('untitled-2', 'two');
        save(LEAD(), 'one', 'untitled-1');
        save(LEAD(), 'two', 'untitled-2');
        release();
        expect(await sourcesOf(recorder, LEAD())).toEqual(['two']);
    });

    it('keeps the history of a file without an id that is renamed and saved', async () => {
        const { move, play, recorder, save } = startApp(root);
        play(A(), 'one');
        await recorder.flush();
        const release = holdScans();
        // Reads the folder for a history of its own.
        play(patch('songs/b.sl'), 'other');
        move(A(), LEAD());
        save(LEAD(), 'one');
        play(LEAD(), 'two');
        release();
        expect(await sourcesOf(recorder, LEAD())).toEqual(['one', 'two']);
    });

    it('keeps the first play of a copy that is saved while its history opens', async () => {
        const app = startApp(root);
        app.play(A(), 'one');
        await app.recorder.flush();
        app.save(A(), 'one');
        fs.copyFileSync(A(), LEAD());
        const stat = fs.promises.lstat;
        let isSaved = false;
        const spy = vi.spyOn(fs.promises, 'lstat').mockImplementation((async (
            ...args: Parameters<typeof stat>
        ) => {
            const at = String(args[0]);
            if (at.endsWith('.jsonl') && !fs.existsSync(at) && !isSaved) {
                isSaved = true;
                app.save(LEAD(), 'two');
            }
            return stat(...args);
        }) as typeof stat);
        app.play(LEAD(), 'two');
        await app.recorder.flush();
        spy.mockRestore();
        expect(isSaved).toBe(true);
        expect(await app.tree(LEAD())).toContainEqual(
            expect.stringMatching(/^two </),
        );
    });

    it('keeps the moves made just after another workspace opens', async () => {
        const release = holdScans();
        const { move, play, recorder } = startApp(root);
        const elsewhere = path.join(root, 'elsewhere');
        fs.mkdirSync(elsewhere);
        fs.writeFileSync(path.join(elsewhere, 'a.sl'), 'x');
        const store = new HistoryStore(elsewhere);
        recorder.setStore(historiesOf(store));
        play(path.join(elsewhere, 'a.sl'), 'one');
        move(path.join(elsewhere, 'a.sl'), path.join(elsewhere, 'b.sl'));
        release();
        await recorder.flush();
        const read = await store.read(path.join(elsewhere, 'b.sl'));
        expect(read!.fold.updates.size).toBe(1);
    });

    it('records a play just before another workspace opens in the one it was of', async () => {
        const { play, recorder } = startApp(root);
        play(A(), 'one');
        const elsewhere = path.join(root, 'elsewhere');
        fs.mkdirSync(elsewhere);
        recorder.setStore(historiesOf(new HistoryStore(elsewhere)));
        await recorder.flush();
        expect(await startApp(root).tree(A())).toEqual(['one < -']);
    });

    it.each(['while they are read', 'once they are read'])(
        'goes on from the unsaved code of a file renamed and saved %s',
        async (when) => {
            const before = startApp(root);
            before.play(A(), 'one');
            before.save(A(), 'one');
            before.play(A(), 'two');
            await before.recorder.flush();

            const release = holdScans();
            const { access, histories, move, play, recorder, save, tree } =
                startApp(root);
            recorder.noteReopened(histories, [{ patch: A(), text: 'two' }]);
            if (when === 'once they are read') {
                release();
                await recorder.flush();
            }
            move(A(), LEAD());
            save(LEAD(), 'two');
            release();
            expect(await access.star(LEAD(), 'two')).toEqual({
                star: 'set',
                unplayed: false,
            });
            play(LEAD(), 'three');
            expect(await tree(LEAD())).toEqual([
                'one < -',
                'two* < one',
                'three < two',
            ]);
        },
    );

    it('goes on from the unsaved code of a file played and renamed at once', async () => {
        const before = startApp(root);
        before.play(A(), 'one');
        before.play(A(), 'two');
        before.save(A(), 'one');
        await before.recorder.flush();

        const { histories, move, play, recorder, tree } = startApp(root);
        recorder.noteReopened(histories, [{ patch: A(), text: 'one' }]);
        fs.writeFileSync(A(), 'edited elsewhere');
        play(A(), 'three');
        move(A(), LEAD());
        expect(await tree(LEAD())).toEqual([
            'one < -',
            'two < one',
            'three < one',
        ]);
    });

    it('keeps a queued play of a file out of the history of a buffer saved over it', async () => {
        const release = holdScans();
        const { play, save, tree } = startApp(root);
        play(A(), 'one');
        save(A(), 'new', 'untitled-1');
        release();
        expect(await tree(A())).toBeNull();
        play(A(), 'new');
        expect(await tree(A())).toEqual(['new < -']);
    });

    it('keeps a play and a rename out of the history of a buffer saved over the file at once', async () => {
        const { access, move, play, recorder, save, tree } = startApp(root);
        play(A(), 'one');
        save(A(), 'one');
        await recorder.flush();
        play(A(), 'two');
        move(A(), LEAD());
        save(LEAD(), 'new', 'untitled-1');
        expect((await access.star(LEAD(), 'new')).star).toBe('none');
        expect(await tree(LEAD())).toBeNull();
    });
});
