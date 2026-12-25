import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampPatchVersionSource } from '../../../shared/patchVersionStamp';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { HistoryRecorder } from '../historyRecorder';
import { HistoryStore } from '../historyStore';
import { historiesOf } from './historiesFixture';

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

    function setup() {
        const { land, playedRuns, record } = playedRunsWithEngine();
        const recorder = new HistoryRecorder({
            playedRuns,
            transport: () => ({ bar: 1, bpm: 120 }),
        });
        const histories = historiesOf(new HistoryStore(root));
        recorder.setStore(histories);
        let updateId = 0;
        /** Lands a run of `source` from the buffer of `file`, or an untitled one. */
        const play = (file: string, source: string) => {
            updateId += 1;
            recorder.noteSubmitted(updateId, {
                filePath: path.isAbsolute(file) ? file : undefined,
                sourceId: file,
            });
            record(file, source, updateId);
            land(updateId);
            playedRuns.check();
        };
        /** Saves `text` to `file` as the app does, `from` an untitled buffer or its own. */
        const save = (file: string, text: string, from?: string) => {
            const id = histories.headerId(file, from !== undefined);
            fs.writeFileSync(file, stampPatchVersionSource(text, '1.0.0', id));
            if (from !== undefined) {
                recorder.noteUntitledSaved(from, file);
            }
        };
        const move = (from: string, to: string) => {
            fs.renameSync(from, to);
            recorder.notePathMoved(from, to);
        };
        return { move, play, recorder, save };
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
        const { move, play, recorder } = setup();
        play(A(), 'one');
        move(A(), LEAD());
        play(LEAD(), 'two');
        release();
        expect(await sourcesOf(recorder, LEAD())).toEqual(['one', 'two']);
    });

    it('finds the history of a file renamed outside the app, played and renamed again', async () => {
        const before = setup();
        before.play(A(), 'one');
        await before.recorder.flush();
        before.save(A(), 'one');
        fs.renameSync(A(), LEAD());

        const release = holdScans();
        const { move, play, recorder } = setup();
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
        const { play, recorder, save } = setup();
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
        const { move, play, recorder, save } = setup();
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
        const { play, recorder, save } = setup();
        play('untitled-1', 'one');
        play('untitled-2', 'two');
        save(LEAD(), 'one', 'untitled-1');
        save(LEAD(), 'two', 'untitled-2');
        release();
        expect(await sourcesOf(recorder, LEAD())).toEqual(['two']);
    });

    it('keeps the history of a file without an id that is renamed and saved', async () => {
        const { move, play, recorder, save } = setup();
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

    it('keeps the moves made just after another workspace opens', async () => {
        const release = holdScans();
        const { move, play, recorder } = setup();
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
});
