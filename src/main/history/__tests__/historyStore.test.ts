import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    parseLines,
    historyIdOf,
    serialize,
    type HistoryRecord,
    type UpdateRecord,
} from '../historyRecords';
import { stampPatchVersionSource } from '../../../shared/patchVersionStamp';
import { HistoryStore, type UntitledHistories } from '../historyStore';
import { historyFilePath } from '../historyWriter';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-store-'));
    fs.mkdirSync(path.join(root, 'songs'));
    fs.writeFileSync(path.join(root, 'songs', 'a.sl'), 'a: $sine(440)');
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

const shoreline = () => path.join(root, '.shoreline');
const recordsOf = (historyId: string) =>
    parseLines(
        fs.readFileSync(historyFilePath(shoreline(), historyId), 'utf8'),
    );
const patch = (rel: string) => path.join(root, ...rel.split('/'));

/** An update playing `src` after update `prev`. */
const update = (
    id: string,
    src: string,
    prev: string | null = null,
    ts = Date.now(),
): UpdateRecord => ({ facets: [], id, prev, src, t: 'u', ts });

describe('HistoryStore', () => {
    it('starts a history named by the file’s path and text', async () => {
        const store = new HistoryStore(root);
        const history = await store.open(patch('songs/a.sl'));
        await store.flush();

        const historyId = historyIdOf('songs/a.sl', 'a: $sine(440)');
        expect(history).toMatchObject({ historyId, updateHead: null });
        expect(recordsOf(historyId)).toEqual([
            expect.objectContaining({ path: 'songs/a.sl', t: 'path' }),
        ]);
        expect(await store.open(patch('songs/a.sl'))).toBe(history);
    });

    it('knows a file by its path through a link to the workspace or its real one', async () => {
        const link = path.join(root, 'link');
        const real = path.join(fs.realpathSync(root), 'songs');
        fs.symlinkSync(real, link);
        const store = new HistoryStore(link);
        const history = (await store.open(path.join(link, 'a.sl')))!;
        expect(await store.open(path.join(real, 'a.sl'))).toBe(history);
        expect(store.headerId(path.join(real, 'a.sl'), false)).toBe(
            history.historyId,
        );
    });

    it('keeps the ID in the header of a file outside the workspace', () => {
        const file = patch('songs/a.sl');
        const store = new HistoryStore(path.join(root, 'elsewhere'));
        expect(store.headerId(file, false)).toBeNull();
        const id = '0190d3c2-7b1e-7c00-8000-000000000001';
        fs.writeFileSync(file, stampPatchVersionSource('x', '1.0.0', id));
        expect(store.headerId(file, false)).toBe(id);
    });

    it('opens nothing outside the workspace, in .shoreline or for other files', async () => {
        fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
        const store = new HistoryStore(root);
        expect(await store.open(path.join(os.tmpdir(), 'x.sl'))).toBeNull();
        expect(await store.open(patch('notes.txt'))).toBeNull();
        expect(await store.open(patch('.shoreline/x.sl'))).toBeNull();
        expect(await store.open('songs/a.sl')).toBeNull();
        expect(await store.open(patch('songs/missing.sl'))).toBeNull();
    });

    it('finds a history by the path it names after the file changed', async () => {
        const first = new HistoryStore(root);
        const history = (await first.open(patch('songs/a.sl')))!;
        first.append(history, update('next', 'a: $sine(220)'));
        await first.flush();
        fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(110)');

        const reopened = await new HistoryStore(root).open(patch('songs/a.sl'));
        expect(reopened).toMatchObject({
            historyId: history.historyId,
            updateHead: { id: 'next', src: 'a: $sine(220)' },
        });
    });

    it('heads the tip playing the file’s text, else the newest', async () => {
        const store = new HistoryStore(root);
        const history = (await store.open(patch('songs/a.sl')))!;
        store.append(history, update('first', 'a: $sine(440)', null, 1));
        store.append(history, update('old', 'a: $sine(1)', 'first', 2));
        store.append(history, update('new', 'a: $sine(2)', 'first', 3));
        await store.flush();

        const headWith = async (text: string) => {
            fs.writeFileSync(patch('songs/a.sl'), text);
            const opened = await new HistoryStore(root).open(
                patch('songs/a.sl'),
            );
            return opened!.updateHead!.id;
        };
        expect(await headWith('a: $sine(1)')).toBe('old');
        expect(await headWith('a: $sine(3)')).toBe('new');
    });

    it('joins the history another machine started for the same file', async () => {
        const historyId = historyIdOf('songs/a.sl', 'a: $sine(440)');
        const file = historyFilePath(shoreline(), historyId);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, serialize(update('theirs', 'a: $sine(440)')));
        const store = new HistoryStore(root);
        const history = await store.open(patch('songs/a.sl'));
        await store.flush();
        expect(history).toMatchObject({
            historyId,
            updateHead: { id: 'theirs' },
        });
        expect(recordsOf(historyId).map((r) => r.t)).toEqual(['u', 'path']);
    });

    it('notes another writer’s appends without losing its own', async () => {
        const store = new HistoryStore(root);
        const history = (await store.open(patch('songs/a.sl')))!;
        await store.flush();
        const file = historyFilePath(shoreline(), history.historyId);
        fs.appendFileSync(
            file,
            serialize({
                id: 'elsewhere',
                path: 'songs/a.sl',
                t: 'path',
                ts: 9,
            }),
        );
        expect(await store.open(patch('songs/a.sl'))).toBe(history);
        store.append(history, {
            id: 'mine',
            path: 'songs/a.sl',
            t: 'path',
            ts: 10,
        });
        await store.flush();
        expect(recordsOf(history.historyId).map((r) => r.id)).toEqual([
            expect.any(String),
            'elsewhere',
            'mine',
        ]);
    });

    describe('once another writer adds to a history', () => {
        const NEXT = 'a: $sine(220)';
        /** Opens the file, then appends another writer's updates, as a pull does. */
        async function pull() {
            const store = new HistoryStore(root);
            const file = patch('songs/a.sl');
            const history = (await store.open(file))!;
            store.append(history, update('mine', 'a: $sine(440)', null, 1));
            history.updateHead = { id: 'mine', src: 'a: $sine(440)', ts: 1 };
            await store.flush();
            const pulled: HistoryRecord[] = [
                update('theirs', NEXT, 'mine', 2),
                update('their newest', 'a: $sine(110)', 'theirs', 3),
            ];
            fs.appendFileSync(
                historyFilePath(shoreline(), history.historyId),
                pulled.map(serialize).join(''),
            );
            return { file, history, store };
        }

        it('follows its newest update when the file’s text came with it', async () => {
            const { file, history, store } = await pull();
            fs.writeFileSync(file, NEXT);
            expect(await store.open(file)).toBe(history);
            expect(history.updateHead?.id).toBe('their newest');
        });

        it('stays where it is while the file does', async () => {
            const { file, history, store } = await pull();
            await store.open(file);
            expect(history.updateHead?.id).toBe('mine');
        });

        it('stays where it is after its own appends', async () => {
            const store = new HistoryStore(root);
            const history = (await store.open(patch('songs/a.sl')))!;
            store.append(history, update('own', 'a: $sine(440)'));
            const flushed = store.flush();
            await store.open(patch('songs/a.sl'));
            await flushed;
            await store.open(patch('songs/a.sl'));
            expect(history.updateHead).toBeNull();
        });
    });

    it('writes back what the file lost while the history was open', async () => {
        const store = new HistoryStore(root);
        const file = patch('songs/a.sl');
        const add = async (id: string, prev: string | null) => {
            const history = (await store.open(file))!;
            store.append(history, update(id, id, prev));
            await store.flush();
            return history;
        };
        const { historyId } = await add('one', null);
        const kept = fs.readFileSync(
            historyFilePath(shoreline(), historyId),
            'utf8',
        );
        await add('two', 'one');

        // Git goes back to an older commit, then to one without the folder.
        fs.writeFileSync(historyFilePath(shoreline(), historyId), kept);
        await add('three', 'two');
        expect(recordsOf(historyId).filter((r) => r.t === 'u')).toHaveLength(3);
        fs.rmSync(shoreline(), { recursive: true });
        await add('four', 'three');

        expect(recordsOf(historyId)).toHaveLength(5);
        expect(fs.existsSync(path.join(shoreline(), '.gitattributes'))).toBe(
            true,
        );
        const reopened = (await new HistoryStore(root).read(file))!;
        expect(reopened.history.historyId).toBe(historyId);
        expect([...reopened.fold.updates.keys()].sort()).toEqual([
            'four',
            'one',
            'three',
            'two',
        ]);
    });

    it('names the path again in a history whose file went before it was opened', async () => {
        const file = patch('songs/a.sl');
        const first = new HistoryStore(root);
        await first.open(file);
        await first.flush();
        const store = new HistoryStore(root);
        await store.open(patch('songs/missing.sl'));
        fs.rmSync(shoreline(), { recursive: true });
        const { historyId } = (await store.open(file))!;
        await store.flush();
        expect(recordsOf(historyId).map((r) => r.t)).toEqual(['path']);
    });

    it('starts a history to record into while a read finds none', async () => {
        const store = new HistoryStore(root);
        const file = patch('songs/a.sl');
        const [read, opened] = await Promise.all([
            store.read(file),
            store.open(file),
        ]);
        expect(read).toBeNull();
        expect(opened).not.toBeNull();
    });

    it('finds the history that arrives with a new file', async () => {
        const store = new HistoryStore(root);
        await store.open(patch('songs/a.sl'));
        await store.flush();
        fs.writeFileSync(patch('songs/pulled.sl'), 'c: $sine(2)');
        fs.writeFileSync(
            historyFilePath(shoreline(), 'theirs'),
            serialize({ id: 'at', path: 'songs/pulled.sl', t: 'path', ts: 1 }),
        );
        expect((await store.open(patch('songs/pulled.sl')))?.historyId).toBe(
            'theirs',
        );
    });

    it('opens a file that was missing the first time once it is there', async () => {
        const store = new HistoryStore(root);
        expect(await store.open(patch('songs/late.sl'))).toBeNull();
        fs.writeFileSync(patch('songs/late.sl'), 'b: $sine(1)');
        expect((await store.open(patch('songs/late.sl')))?.historyId).toBe(
            historyIdOf('songs/late.sl', 'b: $sine(1)'),
        );
    });
});

describe('the histories of untitled buffers', () => {
    it('stay in memory until the buffer is saved, then go on in its file', async () => {
        const changed = vi.fn();
        const store = new HistoryStore(root, { onChanged: changed });
        const history = (await store.open('untitled-1'))!;
        store.append(history, update('one', 'a: $sine(1)'));
        await store.flush();
        expect(fs.existsSync(shoreline())).toBe(false);
        expect(changed).toHaveBeenCalledWith('untitled-1');
        expect((await store.read('untitled-1'))!.fold.updates.size).toBe(1);

        const file = patch('songs/new.sl');
        const id = store.headerId(file, true)!;
        fs.writeFileSync(file, stampPatchVersionSource('x', '1.0.0', id));
        await store.savedAs('untitled-1', file);
        await store.flush();
        expect(await store.read('untitled-1')).toBeNull();
        expect(await store.open(file)).toBe(history);
        expect(history.historyId).toBe(id);
        expect(recordsOf(id).map((r) => r.t)).toEqual(['path', 'u']);
        const reopened = await new HistoryStore(root).open(file);
        expect(reopened).toMatchObject({
            historyId: id,
            updateHead: { id: 'one' },
        });
    });

    it('replace the history of a file they are saved over', async () => {
        const file = patch('songs/a.sl');
        const store = new HistoryStore(root);
        const old = (await store.open(file))!;
        const history = (await store.open('untitled-1'))!;
        store.append(history, update('one', 'a: $sine(1)'));
        const id = store.headerId(file, true)!;
        expect(id).not.toBe(old.historyId);
        fs.writeFileSync(file, stampPatchVersionSource('x', '1.0.0', id));
        await store.savedAs('untitled-1', file);
        await store.flush();
        for (const s of [store, new HistoryStore(root)]) {
            expect((await s.open(file))!.historyId).toBe(id);
        }
    });

    it('are not taken by a file saved from a buffer that never played', async () => {
        const file = patch('songs/a.sl');
        const store = new HistoryStore(root);
        const old = (await store.open(file))!;
        const id = store.headerId(file, true)!;
        fs.writeFileSync(file, stampPatchVersionSource('x', '1.0.0', id));
        await store.savedAs('untitled-1', file);
        expect(await store.read(file)).toBeNull();
        expect((await store.open(file))!.historyId).not.toBe(old.historyId);
    });

    it('outlive a change of workspace', async () => {
        const untitled: UntitledHistories = new Map();
        const history = await new HistoryStore(root, { untitled }).open(
            'untitled-1',
        );
        expect(
            await new HistoryStore(root, { untitled }).open('untitled-1'),
        ).toBe(history);
    });
});
