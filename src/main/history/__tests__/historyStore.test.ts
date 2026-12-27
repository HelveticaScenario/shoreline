import { execFileSync } from 'node:child_process';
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
import { HistoryStore } from '../historyStore';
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

    it('heads the newest update that played the file’s text, else the newest', async () => {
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
        expect(await headWith('a: $sine(440)')).toBe('first');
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

        it('follows the update whose text the file came with', async () => {
            const { file, history, store } = await pull();
            fs.writeFileSync(file, NEXT);
            expect(await store.open(file)).toBe(history);
            expect(history.updateHead?.id).toBe('theirs');
        });

        it('follows it into a file renamed at the same time', async () => {
            const { file, history, store } = await pull();
            fs.rmSync(file);
            const renamed = patch('songs/b.sl');
            fs.writeFileSync(
                renamed,
                stampPatchVersionSource(NEXT, '1.0.0', history.historyId),
            );
            expect(await store.open(renamed)).toBe(history);
            expect(history.updateHead?.id).toBe('theirs');
        });

        it('stays where it is while the file does', async () => {
            const { file, history, store } = await pull();
            await store.open(file);
            expect(history.updateHead?.id).toBe('mine');
        });

        it('stays on unsaved code when the file changes to code nobody played', async () => {
            const { file, history, store } = await pull();
            history.updateHead = { id: 'unsaved', src: 'x', ts: 1 };
            fs.writeFileSync(file, 'typed elsewhere');
            await store.open(file);
            expect(history.updateHead).toMatchObject({ id: 'unsaved' });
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

    it('leaves a workspace that is gone alone, and writes each record once when it is back', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const store = new HistoryStore(root);
        const file = patch('songs/a.sl');
        const away = `${root}-away`;
        const counts: number[] = [];
        for (const id of ['one', 'two', 'three', 'four']) {
            const history = (await store.open(file))!;
            store.append(history, update(id, id));
            await store.flush();
            fs.renameSync(root, away);
            const during = (await store.open(file))!;
            store.append(during, update(`${id} away`, id));
            await store.flush();
            expect(fs.existsSync(root)).toBe(false);
            fs.renameSync(away, root);
            await store.open(file);
            await store.flush();
            counts.push(recordsOf(history.historyId).length);
        }
        expect(counts).toEqual([3, 5, 7, 9]);
        vi.mocked(console.warn).mockRestore();
    });

    it('names the path again in a history whose file went before it was opened', async () => {
        const file = patch('songs/a.sl');
        const first = new HistoryStore(root);
        await first.open(file);
        await first.flush();
        const store = new HistoryStore(root);
        await store.read(patch('songs/missing.sl'));
        fs.rmSync(shoreline(), { recursive: true });
        const { historyId } = (await store.open(file))!;
        await store.flush();
        expect(recordsOf(historyId).map((r) => r.t)).toEqual(['path']);
    });

    it('writes back a record, one of a newer version too, as the line it was', async () => {
        const store = new HistoryStore(root);
        const file = patch('songs/a.sl');
        const { historyId } = (await store.open(file))!;
        await store.flush();
        const newer = serialize({
            mood: 'calm',
            ...update('newer', 'x'),
        } as UpdateRecord);
        const historyFile = historyFilePath(shoreline(), historyId);
        const before = fs.readFileSync(historyFile, 'utf8');
        fs.appendFileSync(historyFile, newer);
        await store.open(file);
        fs.writeFileSync(historyFile, before);
        store.append((await store.open(file))!, update('mine', 'y'));
        await store.flush();
        expect(fs.readFileSync(historyFile, 'utf8')).toContain(`\n${newer}`);
    });

    it('reads the patch’s file once for each change recorded', async () => {
        const store = new HistoryStore(root);
        await store.open(patch('songs/a.sl'));
        const read = vi.spyOn(fs, 'readFileSync');
        await store.open(patch('songs/a.sl'));
        expect(read).toHaveBeenCalledTimes(1);
        read.mockRestore();
    });

    it('reads again neither what it scanned nor what it wrote', async () => {
        const first = new HistoryStore(root);
        const history = (await first.open(patch('songs/a.sl')))!;
        first.append(history, update('one', 'x'));
        await first.flush();

        const store = new HistoryStore(root);
        fs.writeFileSync(patch('songs/b.sl'), 'b');
        fs.writeFileSync(patch('songs/c.sl'), 'c');
        const other = (await store.open(patch('songs/b.sl')))!;
        store.append(other, update('two', 'y'));
        await store.flush();
        const opened = vi.spyOn(fs.promises, 'open');
        expect(await store.read(patch('songs/c.sl'))).toBeNull();
        await store.open(patch('songs/b.sl'));
        expect(opened).not.toHaveBeenCalled();
        opened.mockRestore();
    });

    it.skipIf(process.platform === 'win32')(
        'reads the other histories beside a pipe and a link',
        async () => {
            const first = new HistoryStore(root);
            const { historyId } = (await first.open(patch('songs/a.sl')))!;
            await first.flush();
            execFileSync('mkfifo', [historyFilePath(shoreline(), 'pipe')]);
            const outside = path.join(root, 'outside');
            fs.writeFileSync(
                outside,
                serialize({ id: 'at', path: 'songs/b.sl', t: 'path', ts: 1 }),
            );
            fs.symlinkSync(outside, historyFilePath(shoreline(), 'link'));
            const store = new HistoryStore(root);
            expect(await store.read(patch('songs/b.sl'))).toBeNull();
            fs.writeFileSync(patch('songs/a.sl'), 'edited');
            expect((await store.open(patch('songs/a.sl')))!.historyId).toBe(
                historyId,
            );
        },
    );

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

    it('goes on in one history while the patch’s file is gone and once it is back', async () => {
        const file = patch('songs/a.sl');
        const first = new HistoryStore(root);
        const { historyId } = (await first.open(file))!;
        await first.flush();
        fs.rmSync(file);

        const store = new HistoryStore(root);
        const history = (await store.open(file))!;
        expect(history.historyId).toBe(historyId);
        store.append(history, update('played', 'a: $sine(1)'));
        expect(store.headerId(file, false)).toBe(historyId);
        fs.writeFileSync(file, 'a: $sine(1)');
        expect((await store.read(file))!.fold.updates.size).toBe(1);
    });

    it('starts a history for a patch whose file is gone, which a read does not', async () => {
        const file = patch('songs/late.sl');
        const store = new HistoryStore(root);
        expect(await store.read(file)).toBeNull();
        const history = (await store.open(file))!;
        store.append(history, update('played', 'b: $sine(1)'));
        await store.flush();
        const id = store.headerId(file, false);
        fs.writeFileSync(file, stampPatchVersionSource('x', '1.0.0', id));
        for (const s of [store, new HistoryStore(root)]) {
            expect((await s.read(file))!.fold.updates.size).toBe(1);
        }
    });
});
