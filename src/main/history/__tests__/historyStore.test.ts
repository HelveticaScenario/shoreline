import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    parseLines,
    rootIdOf,
    serialize,
    type HistoryRecord,
} from '../historyRecords';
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
const recordsOf = (rootId: string) =>
    parseLines(fs.readFileSync(historyFilePath(shoreline(), rootId), 'utf8'));
const patch = (rel: string) => path.join(root, ...rel.split('/'));

describe('HistoryStore', () => {
    it('roots a new history in the file’s text, named by path and text', async () => {
        const store = new HistoryStore(root);
        const history = await store.open(patch('songs/a.sl'));
        await store.flush();

        const rootId = rootIdOf('songs/a.sl', 'a: $sine(440)');
        expect(history).toEqual({
            rootId,
            saveHead: null,
            updateHead: {
                id: rootId,
                src: 'a: $sine(440)',
                ts: expect.any(Number),
            },
        });
        expect(recordsOf(rootId)).toEqual([
            expect.objectContaining({
                id: rootId,
                prev: null,
                src: 'a: $sine(440)',
                t: 'u',
            }),
            expect.objectContaining({ path: 'songs/a.sl', t: 'path' }),
        ]);
        expect(await store.open(patch('songs/a.sl'))).toBe(history);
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
        first.append(history, {
            facets: [],
            id: 'next',
            prev: history.updateHead!.id,
            src: 'a: $sine(220)',
            t: 'u',
            ts: Date.now() + 1,
        });
        first.append(history, {
            id: 'save',
            prev: null,
            src: 'a: $sine(220)',
            t: 's',
            ts: Date.now() + 1,
        });
        await first.flush();
        fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(220)');

        const reopened = await new HistoryStore(root).open(patch('songs/a.sl'));
        expect(reopened).toMatchObject({
            rootId: history.rootId,
            saveHead: { id: 'save' },
            updateHead: { id: 'next', src: 'a: $sine(220)' },
        });
    });

    it('heads the tip playing the file’s text, else the newest', async () => {
        const store = new HistoryStore(root);
        const history = (await store.open(patch('songs/a.sl')))!;
        const rootNode = history.updateHead!.id;
        const tip = (id: string, src: string, ts: number) =>
            store.append(history, {
                facets: [],
                id,
                prev: rootNode,
                src,
                t: 'u',
                ts,
            });
        tip('old', 'a: $sine(440) // old', 1);
        tip('new', 'a: $sine(440) // new', 2);
        await store.flush();

        fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(440) // old');
        expect(
            (await new HistoryStore(root).open(patch('songs/a.sl')))!
                .updateHead,
        ).toMatchObject({ id: 'old', src: 'a: $sine(440) // old' });
        fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(440) // merged');
        expect(
            (await new HistoryStore(root).open(patch('songs/a.sl')))!
                .updateHead,
        ).toMatchObject({ id: 'new', src: 'a: $sine(440) // new' });
    });

    it('joins the history another machine started for the same file', async () => {
        const rootId = rootIdOf('songs/a.sl', 'a: $sine(440)');
        const file = historyFilePath(shoreline(), rootId);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
            file,
            serialize({
                facets: [],
                id: rootId,
                prev: null,
                src: 'a: $sine(440)',
                t: 'u',
                ts: 1,
            }),
        );
        const store = new HistoryStore(root);
        const history = await store.open(patch('songs/a.sl'));
        await store.flush();
        expect(history?.rootId).toBe(rootId);
        expect(recordsOf(rootId).map((r) => r.t)).toEqual(['u', 'path']);
    });

    it('notes another writer’s appends without losing its own', async () => {
        const store = new HistoryStore(root);
        const history = (await store.open(patch('songs/a.sl')))!;
        await store.flush();
        const file = historyFilePath(shoreline(), history.rootId);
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
        expect(recordsOf(history.rootId).map((r) => r.id)).toEqual([
            history.rootId,
            expect.any(String),
            'elsewhere',
            'mine',
        ]);
    });

    describe('once another writer adds to a history', () => {
        const NEXT = 'a: $sine(220)';
        /** Opens the file, then appends an update, and a save holding `saved`, as a pull does. */
        async function pull(saved: string) {
            const store = new HistoryStore(root);
            const history = (await store.open(patch('songs/a.sl')))!;
            await store.flush();
            const mine = history.updateHead!;
            const pulled: HistoryRecord[] = [
                {
                    id: 'their save',
                    prev: null,
                    src: saved,
                    t: 's',
                    ts: mine.ts + 1,
                },
                {
                    facets: [],
                    id: 'their update',
                    prev: mine.id,
                    src: 'a: $sine(110)',
                    t: 'u',
                    ts: mine.ts + 2,
                },
            ];
            fs.appendFileSync(
                historyFilePath(shoreline(), history.rootId),
                pulled.map(serialize).join(''),
            );
            return { history, mine, store };
        }

        it('follows its newest nodes when the file’s text came with them', async () => {
            const { history, store } = await pull(NEXT);
            fs.writeFileSync(patch('songs/a.sl'), NEXT);
            expect(await store.open(patch('songs/a.sl'))).toBe(history);
            expect(history.updateHead?.id).toBe('their update');
            expect(history.saveHead?.id).toBe('their save');
        });

        it('stays where it is while the file does', async () => {
            const { history, mine, store } = await pull(NEXT);
            await store.open(patch('songs/a.sl'));
            expect(history.updateHead).toEqual(mine);
            expect(history.saveHead).toBeNull();
        });

        it('stays where it is after its own appends', async () => {
            const store = new HistoryStore(root);
            const history = (await store.open(patch('songs/a.sl')))!;
            const mine = history.updateHead;
            store.append(history, {
                facets: [],
                id: 'own',
                prev: mine!.id,
                src: 'a: $sine(440)',
                t: 'u',
                ts: mine!.ts + 1,
            });
            const flushed = store.flush();
            await store.open(patch('songs/a.sl'));
            await flushed;
            await store.open(patch('songs/a.sl'));
            expect(history.updateHead).toBe(mine);
        });
    });

    it('writes back what the file lost while the history was open', async () => {
        const store = new HistoryStore(root);
        const file = patch('songs/a.sl');
        const save = async (id: string, prev: string | null) => {
            const history = (await store.open(file))!;
            store.append(history, {
                id,
                prev,
                src: id,
                t: 's',
                ts: Date.now(),
            });
            await store.flush();
            return history;
        };
        const { rootId } = await save('one', null);
        const kept = fs.readFileSync(
            historyFilePath(shoreline(), rootId),
            'utf8',
        );
        await save('two', 'one');

        // Git goes back to an older commit, then to one without the folder.
        fs.writeFileSync(historyFilePath(shoreline(), rootId), kept);
        await save('three', 'two');
        expect(recordsOf(rootId).filter((r) => r.t === 's')).toHaveLength(3);
        fs.rmSync(shoreline(), { recursive: true });
        await save('four', 'three');

        expect(recordsOf(rootId)).toHaveLength(6);
        expect(fs.existsSync(path.join(shoreline(), '.gitattributes'))).toBe(
            true,
        );
        const reopened = (await new HistoryStore(root).read(file))!;
        expect(reopened.history.rootId).toBe(rootId);
        expect([...reopened.fold.saves.keys()].sort()).toEqual([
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
        const { rootId } = (await store.open(file))!;
        await store.flush();
        expect(recordsOf(rootId).map((r) => r.t)).toEqual(['u', 'path']);
    });

    it('begins a history with the text its file held when first looked at', async () => {
        const store = new HistoryStore(root);
        const file = patch('songs/a.sl');
        expect(await store.read(file)).toBeNull();
        fs.writeFileSync(file, 'a: $sine(220)');
        const { rootId } = (await store.open(file))!;
        await store.flush();
        expect(recordsOf(rootId)[0]).toMatchObject({
            id: rootId,
            src: 'a: $sine(440)',
        });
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
        expect((await store.open(patch('songs/pulled.sl')))?.rootId).toBe(
            'theirs',
        );
    });

    it('opens a file that was missing the first time once it is there', async () => {
        const store = new HistoryStore(root);
        expect(await store.open(patch('songs/late.sl'))).toBeNull();
        fs.writeFileSync(patch('songs/late.sl'), 'b: $sine(1)');
        expect((await store.open(patch('songs/late.sl')))?.rootId).toBe(
            rootIdOf('songs/late.sl', 'b: $sine(1)'),
        );
    });
});
