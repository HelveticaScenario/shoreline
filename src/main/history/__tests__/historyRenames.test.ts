import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines, type HistoryRecord } from '../historyRecords';
import {
    HistoryContents,
    contentHashOf,
    movedFile,
    movedPath,
} from '../historyRenames';
import { DEFAULT_PATCH } from '../../../shared/defaultPatch';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';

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
const recordsOf = (rootId: string) =>
    parseLines(
        fs.readFileSync(
            historyFilePath(path.join(root, '.shoreline'), rootId),
            'utf8',
        ),
    );
const pathOf = (rootId: string) => {
    const contents = new HistoryContents(path.join(root, '.shoreline'));
    for (const record of recordsOf(rootId)) {
        contents.note(rootId, record);
    }
    return contents.pathOf(rootId);
};

describe('moved paths', () => {
    it('follows a file or folder move to the paths under it, and only those', () => {
        expect(movedPath('songs/a.sl', 'songs/a.sl', 'x.sl')).toBe('x.sl');
        expect(movedPath('songs/a.sl', 'songs', 'live/set')).toBe(
            'live/set/a.sl',
        );
        expect(movedPath('songs2/a.sl', 'songs', 'live')).toBeNull();
        expect(movedFile('/ws/songs/a.sl', '/ws/songs', '/ws/live')).toBe(
            path.join('/ws/live', 'a.sl'),
        );
        expect(movedFile('/ws/songs2/a.sl', '/ws/songs', '/ws/live')).toBe(
            null,
        );
        expect(movedFile('/ws/a.sl', '/ws/a.sl', '/ws/b.sl')).toBe('/ws/b.sl');
    });
});

describe('HistoryContents', () => {
    const records: HistoryRecord[] = [
        { facets: [], id: 'r', prev: null, src: 'root', t: 'u', ts: 1 },
        { id: 'p1', path: 'a.sl', t: 'path', ts: 1 },
        { id: 's1', prev: null, src: 'one', t: 's', ts: 2 },
        { id: 's2', prev: 's1', src: 'two', t: 's', ts: 3 },
        { id: 'st', prev: 's2', src: 'stashed', stash: true, t: 's', ts: 4 },
        { id: 'p2', path: 'b.sl', t: 'path', ts: 5 },
    ];

    it('names the newest path and the newest disk save, in any order', () => {
        for (const order of [records, [...records].reverse()]) {
            const contents = new HistoryContents(root);
            for (const record of [...order, ...order]) {
                contents.note('r', record);
            }
            expect(contents.pathOf('r')).toBe('b.sl');
            expect(contents.matching(contentHashOf('two'))).toEqual(['r']);
            expect(contents.matching(contentHashOf('stashed'))).toEqual([]);
            expect(contents.matching(contentHashOf('root'))).toEqual([]);
        }
    });

    it('matches a history with no save by its root text', () => {
        const contents = new HistoryContents(root);
        contents.note('r', records[0]);
        expect(contents.matching(contentHashOf('root'))).toEqual(['r']);
    });
});

describe('renames inside the app', () => {
    it('moves a file’s history, read again from disk by its new path', async () => {
        const store = new HistoryStore(root);
        const history = (await store.open(patch('songs/a.sl')))!;
        fs.renameSync(patch('songs/a.sl'), patch('songs/lead.sl'));
        await store.moved(patch('songs/a.sl'), patch('songs/lead.sl'));
        await store.flush();

        expect(pathOf(history.rootId)).toBe('songs/lead.sl');
        expect(await store.open(patch('songs/lead.sl'))).toBe(history);
        const reopened = new HistoryStore(root);
        expect((await reopened.open(patch('songs/lead.sl')))?.rootId).toBe(
            history.rootId,
        );
    });

    it.each(['a: $sine(440)', DEFAULT_PATCH])(
        'keeps the history of a renamed file apart from a new file of its old name and text %j',
        async (text) => {
            fs.writeFileSync(patch('songs/a.sl'), text);
            const store = new HistoryStore(root);
            const renamed = (await store.open(patch('songs/a.sl')))!;
            fs.renameSync(patch('songs/a.sl'), patch('songs/b.sl'));
            await store.moved(patch('songs/a.sl'), patch('songs/b.sl'));
            fs.writeFileSync(patch('songs/a.sl'), text);
            const fresh = (await store.open(patch('songs/a.sl')))!;
            expect(fresh.rootId).not.toBe(renamed.rootId);
            await store.flush();

            const reopened = new HistoryStore(root);
            expect((await reopened.open(patch('songs/a.sl')))!.rootId).toBe(
                fresh.rootId,
            );
            expect((await reopened.open(patch('songs/b.sl')))!.rootId).toBe(
                renamed.rootId,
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
        await store.moved(patch('songs/a.sl'), patch('songs/b.sl'));

        const moved = await store.open(patch('songs/b.sl'));
        expect(moved!.rootId).not.toBe(deleted!.rootId);
        await store.flush();
        const reopened = await new HistoryStore(root).open(patch('songs/b.sl'));
        expect(reopened!.rootId).toBe(moved!.rootId);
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
        await store.moved(patch('songs'), patch('set'));
        await store.flush();

        expect(pathOf(a.rootId)).toBe('set/a.sl');
        expect(pathOf(b.rootId)).toBe('set/b.sl');
        expect(await store.open(patch('set/a.sl'))).toBe(loadedA);
        expect((await store.open(patch('set/b.sl')))?.rootId).toBe(b.rootId);
    });

    it('records a run that lands after its file moved in the moved file’s history', async () => {
        const { land, playedRuns, recordSource } = playedRunsWithEngine();
        const recorder = new HistoryRecorder({
            playedRuns,
            transport: () => ({ bar: 1, bpm: 120 }),
        });
        const store = new HistoryStore(root);
        recorder.setStore(store);
        const history = (await store.open(patch('songs/a.sl')))!;

        recorder.noteSubmitted(1, {
            filePath: patch('songs/a.sl'),
            sourceId: 'a',
        });
        recordSource('a', 'a: $sine(220)', 1);
        fs.renameSync(patch('songs/a.sl'), patch('songs/lead.sl'));
        recorder.notePathMoved(patch('songs/a.sl'), patch('songs/lead.sl'));
        land(1);
        playedRuns.played();
        recorder.noteSave(patch('songs/lead.sl'), 'a: $sine(220)');
        await recorder.flush();

        const records = recordsOf(history.rootId);
        const update = records.find((r) => r.t === 'u' && r.prev !== null);
        expect(update).toMatchObject({ src: 'a: $sine(220)' });
        expect(records.find((r) => r.t === 's')).toMatchObject({
            u: update!.id,
        });
        expect(pathOf(history.rootId)).toBe('songs/lead.sl');
    });
});

describe('renames outside the app', () => {
    async function historyOfA(): Promise<string> {
        const store = new HistoryStore(root);
        const { rootId } = (await store.open(patch('songs/a.sl')))!;
        store.append((await store.open(patch('songs/a.sl')))!, {
            id: 'save',
            prev: null,
            src: 'a: $sine(440) // saved',
            t: 's',
            ts: Date.now(),
        });
        await store.flush();
        fs.writeFileSync(patch('songs/a.sl'), 'a: $sine(440) // saved');
        return rootId;
    }

    it('adopts the history of a renamed file by its last saved text', async () => {
        const rootId = await historyOfA();
        fs.renameSync(patch('songs/a.sl'), patch('songs/moved.sl'));

        const store = new HistoryStore(root);
        const history = await store.open(patch('songs/moved.sl'));
        await store.flush();

        expect(history?.rootId).toBe(rootId);
        expect(history?.saveHead?.id).toBe('save');
        expect(pathOf(rootId)).toBe('songs/moved.sl');
        expect(
            fs.readdirSync(path.join(root, '.shoreline', 'history')),
        ).toEqual([`${rootId}.jsonl`]);
    });

    it('starts a fresh history for a copy whose original is still there', async () => {
        const rootId = await historyOfA();
        fs.copyFileSync(patch('songs/a.sl'), patch('songs/copy.sl'));

        const store = new HistoryStore(root);
        const copy = await store.open(patch('songs/copy.sl'));
        const original = await store.open(patch('songs/a.sl'));
        await store.flush();

        expect(copy?.rootId).not.toBe(rootId);
        expect(original?.rootId).toBe(rootId);
        expect(pathOf(copy!.rootId)).toBe('songs/copy.sl');
        expect(pathOf(rootId)).toBe('songs/a.sl');
    });

    it('adopts a deleted file’s history once its text reappears elsewhere', async () => {
        const store = new HistoryStore(root);
        const { rootId } = (await store.open(patch('songs/b.sl')))!;
        await store.flush();
        fs.rmSync(patch('songs/b.sl'));

        fs.writeFileSync(patch('b-again.sl'), 'b: $saw(110)');
        expect((await store.open(patch('b-again.sl')))?.rootId).toBe(rootId);
        await store.flush();
        expect(pathOf(rootId)).toBe('b-again.sl');
    });

    it('lets one orphan be adopted once when two files with its text appear', async () => {
        const store = new HistoryStore(root);
        const { rootId } = (await store.open(patch('songs/b.sl')))!;
        await store.flush();
        fs.renameSync(patch('songs/b.sl'), patch('one.sl'));
        fs.copyFileSync(patch('one.sl'), patch('two.sl'));

        const [one, two] = await Promise.all([
            store.open(patch('one.sl')),
            store.open(patch('two.sl')),
        ]);
        expect(
            [one?.rootId, two?.rootId].filter((id) => id === rootId),
        ).toEqual([rootId]);
    });

    it.each([
        ['blank', '\n'],
        ['the default patch', DEFAULT_PATCH],
        [
            'the default patch in double quotes',
            DEFAULT_PATCH.replace(/'/g, '"'),
        ],
    ])(
        'starts a fresh history for a new file holding %s text',
        async (_case, text) => {
            fs.writeFileSync(patch('sketch.sl'), text);
            const store = new HistoryStore(root);
            const { rootId } = (await store.open(patch('sketch.sl')))!;
            await store.flush();
            fs.rmSync(patch('sketch.sl'));

            fs.writeFileSync(patch('bass.sl'), text);
            const fresh = new HistoryStore(root);
            expect((await fresh.open(patch('bass.sl')))?.rootId).not.toBe(
                rootId,
            );
        },
    );

    it('starts a fresh history for a copy even when an older orphan held its text', async () => {
        const store = new HistoryStore(root);
        const orphan = (await store.open(patch('songs/b.sl')))!.rootId;
        fs.rmSync(patch('songs/b.sl'));
        fs.writeFileSync(patch('other.sl'), 'o: $tri(220)');
        const other = (await store.open(patch('other.sl')))!;
        store.append(other, {
            id: 'save',
            prev: null,
            src: 'b: $saw(110)',
            t: 's',
            ts: Date.now(),
        });
        await store.flush();
        fs.writeFileSync(patch('other.sl'), 'b: $saw(110)');

        fs.writeFileSync(patch('copy.sl'), 'b: $saw(110)');
        const fresh = new HistoryStore(root);
        const copy = (await fresh.open(patch('copy.sl')))!.rootId;
        expect([orphan, other.rootId]).not.toContain(copy);
    });
});
