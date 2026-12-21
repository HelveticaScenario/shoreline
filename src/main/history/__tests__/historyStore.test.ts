import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseLines, rootIdOf, serialize } from '../historyRecords';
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
            updateHead: { id: rootId, src: 'a: $sine(440)' },
        });
        expect(recordsOf(rootId)).toEqual([
            expect.objectContaining({
                id: rootId,
                p: [],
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
            p: [history.updateHead!.id],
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
        expect(reopened).toEqual({
            rootId: history.rootId,
            saveHead: 'save',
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
                p: [rootNode],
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
        ).toEqual({ id: 'old', src: 'a: $sine(440) // old' });
        fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(440) // merged');
        expect(
            (await new HistoryStore(root).open(patch('songs/a.sl')))!
                .updateHead,
        ).toEqual({ id: 'new', src: 'a: $sine(440) // new' });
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
                p: [],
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

    it('opens a file that was missing the first time once it is there', async () => {
        const store = new HistoryStore(root);
        expect(await store.open(patch('songs/late.sl'))).toBeNull();
        fs.writeFileSync(patch('songs/late.sl'), 'b: $sine(1)');
        expect((await store.open(patch('songs/late.sl')))?.rootId).toBe(
            rootIdOf('songs/late.sl', 'b: $sine(1)'),
        );
    });
});
