import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampPatchVersionSource } from '../../../shared/patchVersionStamp';
import { parseLines, type UpdateRecord } from '../historyRecords';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';
import { PatchHistories } from '../patchHistories';

let root: string;
let untitledDir: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-histories-'));
    untitledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-untitled-'));
    fs.writeFileSync(path.join(root, 'a.sl'), 'a: $sine(440)');
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
    fs.rmSync(untitledDir, { force: true, recursive: true });
});

const update = (
    id: string,
    src: string,
    prev: string | null = null,
    ts = Date.now(),
): UpdateRecord => ({ facets: [], id, prev, src, t: 'u', ts });

/** The histories of one run of the app. */
const start = (onChanged?: (filePath: string) => void) =>
    new PatchHistories(
        new HistoryStore(untitledDir, { onChanged }),
        new HistoryStore(root),
    );

/** Plays `records` from `patch` and writes them. */
async function play(
    histories: PatchHistories,
    patch: string,
    ...records: UpdateRecord[]
) {
    const history = (await histories.open(patch))!;
    for (const record of records) {
        histories.append(history, record);
    }
    await histories.flush();
    return history;
}

/** Writes the file at `file` as a save of an untitled buffer does; returns its id. */
function saveFresh(histories: PatchHistories, file: string): string {
    const id = histories.headerId(file, true)!;
    fs.writeFileSync(file, stampPatchVersionSource('x', '1.0.0', id));
    return id;
}

const updatesOf = async (histories: PatchHistories, patch: string) => [
    ...((await histories.read(patch))?.fold.updates.keys() ?? []),
];
const untitledFiles = () => {
    const dir = path.join(untitledDir, '.shoreline', 'history');
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

describe('the history of an untitled buffer', () => {
    it('comes back with the buffer, and no other buffer’s does', async () => {
        const first = start();
        await play(first, 'untitled-1', update('one', 'a: $sine(1)'));
        await play(first, 'untitled-2', update('two', 'b: $sine(2)'));
        expect(fs.existsSync(path.join(root, '.shoreline'))).toBe(false);

        const next = start();
        await next.reopened([{ patch: 'untitled-1', text: 'a: $sine(1)' }]);
        expect(await updatesOf(next, 'untitled-1')).toEqual(['one']);
        expect(await updatesOf(next, 'untitled-2')).toEqual([]);
        expect(untitledFiles()).toHaveLength(1);
    });

    it('goes on in the buffer’s file once it is saved, that run or a later one', async () => {
        const file = path.join(root, 'new.sl');
        await play(start(), 'untitled-1', update('one', 'a: $sine(1)'));

        const histories = start();
        const history = await play(histories, 'untitled-1');
        const id = saveFresh(histories, file);
        await histories.savedAs('untitled-1', file)();

        expect(await histories.read('untitled-1')).toBeNull();
        expect(untitledFiles()).toEqual([]);
        expect(await histories.open(file)).toBe(history);
        const written = parseLines(
            fs.readFileSync(
                historyFilePath(path.join(root, '.shoreline'), id),
                'utf8',
            ),
        );
        expect(written.map((r) => (r.t === 'path' ? r.path : r.id))).toEqual([
            'new.sl',
            'one',
        ]);
        expect((await start().open(file))!.updateHead?.id).toBe('one');
    });

    it('replaces that of a file it is saved over', async () => {
        const file = path.join(root, 'a.sl');
        const histories = start();
        await play(histories, file, update('old', 'a: $sine(440)'));
        await play(histories, 'untitled-1', update('one', 'a: $sine(1)'));
        saveFresh(histories, file);
        await histories.savedAs('untitled-1', file)();
        for (const h of [histories, start()]) {
            expect(await updatesOf(h, file)).toEqual(['one']);
        }
    });

    it('is not taken from a file that a buffer which never played is saved over', async () => {
        const file = path.join(root, 'a.sl');
        const histories = start();
        await play(histories, file, update('old', 'a: $sine(440)'));
        saveFresh(histories, file);
        await histories.savedAs('untitled-1', file)();
        expect(await histories.read(file)).toBeNull();
    });

    it('goes when the buffer closes, whose id the next one takes', async () => {
        const changed = vi.fn();
        const histories = start(changed);
        await play(histories, 'untitled-1', update('one', 'a: $sine(1)'));
        expect(changed).toHaveBeenCalledWith(
            path.join(untitledDir, 'untitled-1.sl'),
        );
        await histories.untitledClosed('untitled-1');
        expect(untitledFiles()).toEqual([]);
        await play(histories, 'untitled-1', update('two', 'a: $sine(1)'));
        for (const h of [histories, start()]) {
            expect(await updatesOf(h, 'untitled-1')).toEqual(['two']);
        }
    });

    it('is kept without a workspace folder, and through a change of it', async () => {
        const untitled = new HistoryStore(untitledDir);
        const history = await play(
            new PatchHistories(untitled, null),
            'untitled-1',
            update('one', 'a: $sine(1)'),
        );
        const elsewhere = new PatchHistories(untitled, new HistoryStore(root));
        expect(await elsewhere.open('untitled-1')).toBe(history);
    });
});

describe('the update a reopened buffer goes on from', () => {
    /** `first` led to `saved`, which the file holds, and after a restore to `newest`. */
    const branched = [
        update('first', 'A', null, 1),
        update('saved', 'B', 'first', 2),
        update('newest', 'C', 'first', 3),
    ];
    const file = () => path.join(root, 'a.sl');
    const headOnceReopened = async (text?: string) => {
        fs.writeFileSync(file(), 'B');
        await play(start(), file(), ...branched);
        const histories = start();
        await histories.reopened(
            text === undefined ? [] : [{ patch: file(), text }],
        );
        return (await histories.open(file()))!.updateHead?.id;
    };

    it.each([
        ['the saved text', undefined, 'saved'],
        ['unsaved code that played last', 'C', 'newest'],
        ['unsaved code that was restored', 'A', 'first'],
        ['unsaved code that never played', 'D', 'newest'],
    ])('with %s', async (_case, text, head) => {
        expect(await headOnceReopened(text)).toBe(head);
    });

    it('is the same once its file is renamed', async () => {
        fs.writeFileSync(file(), 'B');
        await play(start(), file(), ...branched);
        const histories = start();
        await histories.reopened([{ patch: file(), text: 'C' }]);
        const renamed = path.join(root, 'b.sl');
        fs.renameSync(file(), renamed);
        await histories.moved(file(), renamed)();
        expect((await histories.open(renamed))!.updateHead?.id).toBe('newest');
    });

    it('is the one its file held before the first save', async () => {
        fs.writeFileSync(file(), 'B');
        await play(start(), file(), ...branched);
        const histories = start();
        await histories.open('untitled-1');
        const id = await vi.waitFor(() => {
            const found = histories.headerId(file(), false);
            expect(found).not.toBeNull();
            return found;
        });
        fs.writeFileSync(file(), stampPatchVersionSource('D', '1.0.0', id));
        expect((await histories.open(file()))!.updateHead?.id).toBe('saved');
    });
});
