import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines, type HistoryRecord } from '../historyRecords';
import { HistoryContents, movedFile } from '../historyRenames';
import { DEFAULT_PATCH } from '../../../shared/defaultPatch';
import {
    patchIdOf,
    stampPatchVersionSource,
} from '../../../shared/patchVersionStamp';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';
import { historiesOf, startApp } from './historiesFixture';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-renames-'));
    fs.mkdirSync(path.join(root, 'songs'));
    fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(440)');
    fs.writeFileSync(patch('songs/b.sl'), 'b: $saw(110)');
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

const patch = (rel: string) => path.join(root, ...rel.split('/'));
const recordsOf = (historyId: string) =>
    parseLines(
        fs.readFileSync(
            historyFilePath(path.join(root, '.shoreline'), historyId),
            'utf8',
        ),
    );
const pathOf = (historyId: string) => {
    const contents = new HistoryContents(path.join(root, '.shoreline'));
    for (const record of recordsOf(historyId)) {
        contents.note(historyId, record);
    }
    return contents.pathOf(historyId);
};

describe('moved files', () => {
    it('follow a file or folder move to the files under it, and only those', () => {
        expect(movedFile('/ws/songs/a.sl', '/ws/songs', '/ws/live')).toBe(
            path.join('/ws/live', 'a.sl'),
        );
        expect(movedFile('/ws/songs2/a.sl', '/ws/songs', '/ws/live')).toBe(
            null,
        );
        expect(movedFile('/ws/a.sl', '/ws/a.sl', '/ws/b.sl')).toBe('/ws/b.sl');
        expect(movedFile('untitled-1', process.cwd(), '/ws')).toBeNull();
    });
});

describe('HistoryContents', () => {
    it('parses nothing but the paths as it looks through every history', async () => {
        const { play, recorder } = startApp(root);
        play(patch('songs/a.sl'), 'one');
        play(patch('songs/a.sl'), 'two');
        await recorder.flush();
        const contents = new HistoryContents(path.join(root, '.shoreline'));
        const parse = vi.spyOn(JSON, 'parse');
        await contents.scan();
        expect(contents.paths().map((named) => named.path)).toEqual([
            'songs/a.sl',
        ]);
        expect(parse).toHaveBeenCalledTimes(1);
        parse.mockRestore();
    });

    it('names the newest path, whatever order records come in', () => {
        const records: HistoryRecord[] = [
            { id: 'p1', path: 'a.sl', t: 'path', ts: 1 },
            { facets: [], id: 'u', prev: null, src: 'x', t: 'u', ts: 9 },
            { id: 'p2', path: 'b.sl', t: 'path', ts: 5 },
        ];
        for (const order of [records, [...records].reverse()]) {
            const contents = new HistoryContents(root);
            for (const record of [...order, ...order]) {
                contents.note('h', record);
            }
            expect(contents.pathOf('h')).toBe('b.sl');
            expect(contents.at('a.sl')).toBeNull();
            expect(contents.at('b.sl')).toMatchObject({ historyId: 'h' });
        }
    });
});

describe('renames inside the app', () => {
    it('moves a file’s history, read again from disk by its new path', async () => {
        const store = new HistoryStore(root);
        const history = (await store.open(patch('songs/a.sl')))!;
        fs.renameSync(patch('songs/a.sl'), patch('songs/lead.sl'));
        await store.moved(patch('songs/a.sl'), patch('songs/lead.sl'))();
        await store.flush();

        expect(pathOf(history.historyId)).toBe('songs/lead.sl');
        expect(await store.open(patch('songs/lead.sl'))).toBe(history);
        const reopened = new HistoryStore(root);
        expect((await reopened.open(patch('songs/lead.sl')))?.historyId).toBe(
            history.historyId,
        );
    });

    it.each(['a: $sine(440)', DEFAULT_PATCH])(
        'keeps the history of a renamed file apart from a new file of its old name and text %j',
        async (text) => {
            fs.writeFileSync(patch('songs/a.sl'), text);
            const store = new HistoryStore(root);
            const renamed = (await store.open(patch('songs/a.sl')))!;
            fs.renameSync(patch('songs/a.sl'), patch('songs/b.sl'));
            await store.moved(patch('songs/a.sl'), patch('songs/b.sl'))();
            fs.writeFileSync(patch('songs/a.sl'), text);
            const fresh = (await store.open(patch('songs/a.sl')))!;
            expect(fresh.historyId).not.toBe(renamed.historyId);
            await store.flush();

            const reopened = new HistoryStore(root);
            expect((await reopened.open(patch('songs/a.sl')))!.historyId).toBe(
                fresh.historyId,
            );
            expect((await reopened.open(patch('songs/b.sl')))!.historyId).toBe(
                renamed.historyId,
            );
        },
    );

    it('leaves behind the history of a deleted file whose name it takes', async () => {
        fs.writeFileSync(patch('songs/b.sl'), 'b: $saw(1)');
        await new HistoryStore(root).open(patch('songs/a.sl'));
        const store = new HistoryStore(root);
        const deleted = await store.open(patch('songs/b.sl'));
        fs.rmSync(patch('songs/b.sl'));
        fs.renameSync(patch('songs/a.sl'), patch('songs/b.sl'));
        await store.moved(patch('songs/a.sl'), patch('songs/b.sl'))();

        const moved = await store.open(patch('songs/b.sl'));
        expect(moved!.historyId).not.toBe(deleted!.historyId);
        await store.flush();
        const reopened = await new HistoryStore(root).open(patch('songs/b.sl'));
        expect(reopened!.historyId).toBe(moved!.historyId);
    });

    it('stamps a path after every history that named it, within one millisecond', () => {
        vi.useFakeTimers();
        const contents = new HistoryContents(root);
        const deleted = contents.pathRecord('deleted', 'songs/b.sl');
        const moved = contents.pathRecord('moved', 'songs/b.sl');
        vi.useRealTimers();
        expect(moved.ts).toBeGreaterThan(deleted.ts);
    });

    it('moves every history under a moved folder, loaded or not', async () => {
        const first = new HistoryStore(root);
        const a = (await first.open(patch('songs/a.sl')))!;
        const b = (await first.open(patch('songs/b.sl')))!;
        await first.flush();

        const store = new HistoryStore(root);
        const loadedA = (await store.open(patch('songs/a.sl')))!;
        fs.renameSync(patch('songs'), patch('set'));
        await store.moved(patch('songs'), patch('set'))();
        await store.flush();

        expect(pathOf(a.historyId)).toBe('set/a.sl');
        expect(pathOf(b.historyId)).toBe('set/b.sl');
        expect(await store.open(patch('set/a.sl'))).toBe(loadedA);
        expect((await store.open(patch('set/b.sl')))?.historyId).toBe(
            b.historyId,
        );
    });

    it.each([
        ['a', () => 'a'],
        ['the file’s path', () => patch('songs/a.sl')],
    ])(
        'records a run of buffer %s that lands after its file moved in the moved file’s history',
        async (_id, idOf) => {
            const sourceId = idOf();
            const { land, playedRuns, record } = playedRunsWithEngine();
            const recorder = new HistoryRecorder({
                playedRuns,
                transport: () => ({ bar: 1, bpm: 120 }),
            });
            const store = new HistoryStore(root);
            recorder.setStore(historiesOf(store));
            const history = (await store.open(patch('songs/a.sl')))!;

            recorder.noteSubmitted(1, {
                filePath: patch('songs/a.sl'),
                sourceId,
            });
            record(sourceId, 'a: $sine(220)', 1);
            fs.renameSync(patch('songs/a.sl'), patch('songs/lead.sl'));
            recorder.notePathMoved(patch('songs/a.sl'), patch('songs/lead.sl'));
            land(1);
            playedRuns.check();
            await recorder.flush();

            const records = recordsOf(history.historyId);
            expect(records.find((r) => r.t === 'u')).toMatchObject({
                src: 'a: $sine(220)',
            });
            expect(pathOf(history.historyId)).toBe('songs/lead.sl');
        },
    );
});

describe('the id in a patch’s header', () => {
    const A = () => patch('songs/a.sl');
    /** Writes `text` to the file at `rel` as a save through `store` does. */
    const save = (store: HistoryStore, rel: string, text: string) => {
        const id = store.headerId(patch(rel), false);
        fs.writeFileSync(
            patch(rel),
            stampPatchVersionSource(text, '1.0.0', id),
        );
        return id;
    };
    const idIn = (rel: string) =>
        patchIdOf(fs.readFileSync(patch(rel), 'utf8'));
    const openedId = async (store: HistoryStore, rel: string) =>
        (await store.open(patch(rel)))?.historyId;

    it('comes with the first save, and playing leaves the file as it is', async () => {
        const store = new HistoryStore(root);
        const before = fs.readFileSync(A(), 'utf8');
        const historyId = await openedId(store, 'songs/a.sl');
        await store.flush();
        expect(fs.readFileSync(A(), 'utf8')).toBe(before);
        expect(save(store, 'songs/a.sl', 'next')).toBe(historyId);
        expect(await openedId(store, 'songs/a.sl')).toBe(historyId);
    });

    it('names the history of a patch saved before it plays', async () => {
        const store = new HistoryStore(root);
        await openedId(store, 'songs/b.sl');
        const id = save(store, 'songs/a.sl', 'edited');
        expect(await openedId(store, 'songs/a.sl')).toBe(id);
    });

    it('finds the history of a file renamed outside the app', async () => {
        const store = new HistoryStore(root);
        const historyId = await openedId(store, 'songs/a.sl');
        await store.flush();
        save(store, 'songs/a.sl', 'a: $sine(1)');
        fs.renameSync(A(), patch('moved.sl'));

        for (const s of [store, new HistoryStore(root)]) {
            expect(await openedId(s, 'moved.sl')).toBe(historyId);
        }
        await store.flush();
        expect(pathOf(historyId!)).toBe('moved.sl');
        expect(
            fs.readdirSync(path.join(root, '.shoreline', 'history')),
        ).toEqual([`${historyId}.jsonl`]);
    });

    it('stays with the original of a copied file, whichever plays first', async () => {
        const first = new HistoryStore(root);
        const historyId = await openedId(first, 'songs/a.sl');
        save(first, 'songs/a.sl', 'a: $sine(1)');
        await first.flush();
        fs.copyFileSync(A(), patch('songs/copy.sl'));

        const store = new HistoryStore(root);
        const copyId = await openedId(store, 'songs/copy.sl');
        expect(copyId).not.toBe(historyId);
        expect(await openedId(store, 'songs/a.sl')).toBe(historyId);
        await store.flush();
        const reopened = new HistoryStore(root);
        expect(await openedId(reopened, 'songs/copy.sl')).toBe(copyId);
        expect(save(reopened, 'songs/copy.sl', 'a: $sine(2)')).toBe(copyId);
        expect(await openedId(reopened, 'songs/copy.sl')).toBe(copyId);
        expect(idIn('songs/a.sl')).toBe(historyId);
    });

    it('is a new one for a copy saved before it plays', async () => {
        const store = new HistoryStore(root);
        const historyId = await openedId(store, 'songs/a.sl');
        save(store, 'songs/a.sl', 'a: $sine(1)');
        fs.copyFileSync(A(), patch('songs/copy.sl'));
        const copyId = save(store, 'songs/copy.sl', 'a: $sine(2)');
        expect(copyId).not.toBe(historyId);
        expect(await openedId(store, 'songs/copy.sl')).toBe(copyId);
        expect(await openedId(store, 'songs/a.sl')).toBe(historyId);
    });

    it('comes back with the next save once an older version dropped it', async () => {
        const first = new HistoryStore(root);
        const historyId = await openedId(first, 'songs/a.sl');
        save(first, 'songs/a.sl', 'a: $sine(1)');
        await first.flush();
        fs.writeFileSync(A(), 'a: $sine(1)');

        for (const store of [first, new HistoryStore(root)]) {
            expect(await openedId(store, 'songs/a.sl')).toBe(historyId);
        }
        expect(save(first, 'songs/a.sl', 'a: $sine(2)')).toBe(historyId);
        expect(idIn('songs/a.sl')).toBe(historyId);
    });

    it('follows files two of which swap names outside the app', async () => {
        const store = new HistoryStore(root);
        const a = await openedId(store, 'songs/a.sl');
        const b = await openedId(store, 'songs/b.sl');
        save(store, 'songs/a.sl', 'a');
        save(store, 'songs/b.sl', 'b');
        fs.renameSync(A(), patch('t.sl'));
        fs.renameSync(patch('songs/b.sl'), A());
        fs.renameSync(patch('t.sl'), patch('songs/b.sl'));
        expect(await openedId(store, 'songs/a.sl')).toBe(b);
        expect(await openedId(store, 'songs/b.sl')).toBe(a);
    });

    it('keeps case-only spellings of one file in one history', async () => {
        const store = new HistoryStore(root);
        const historyId = await openedId(store, 'songs/a.sl');
        save(store, 'songs/a.sl', 'a');
        if (fs.existsSync(patch('songs/A.sl'))) {
            expect(await openedId(store, 'songs/A.sl')).toBe(historyId);
        }
    });

    it('is none for a file outside the workspace or no patch', () => {
        const store = new HistoryStore(root);
        expect(store.headerId(path.join(os.tmpdir(), 'x.sl'), true)).toBeNull();
        expect(store.headerId(patch('notes.txt'), false)).toBeNull();
    });
});
