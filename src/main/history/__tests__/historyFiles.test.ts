import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    appendLines,
    readHistoryFile,
    stampAfterAppend,
} from '../historyFiles';
import {
    PATH_RECORD_MARK,
    serialize,
    type HistoryRecord,
} from '../historyRecords';

let file: string;
beforeEach(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-files-'));
    file = path.join(dir, 'a.jsonl');
});
afterEach(() => {
    fs.rmSync(path.dirname(file), { force: true, recursive: true });
});

const update = (id: string, src: string): HistoryRecord => ({
    facets: [],
    id,
    prev: null,
    src,
    t: 'u',
    ts: 1,
});
const at = (id: string): HistoryRecord => ({
    id,
    path: 'a.sl',
    t: 'path',
    ts: 2,
});

describe('reading a history file', () => {
    it('gives every record of one read in many pieces, or those asked for', async () => {
        const records = [
            at('p1'),
            update('u1', 'é'.repeat(100_000)),
            update('u2', PATH_RECORD_MARK),
            at('p2'),
            update('u3', '\u2028\n♪'.repeat(50_000)),
        ];
        fs.writeFileSync(file, records.map(serialize).join('').trimEnd());
        expect((await readHistoryFile(file))!.records).toEqual(records);
        const paths = await readHistoryFile(file, {
            holding: PATH_RECORD_MARK,
        });
        expect(paths!.records.map(({ id }) => id)).toEqual(['p1', 'p2']);
    });

    it('gives nothing while the file is as it was, and no records once it is gone', async () => {
        fs.writeFileSync(file, serialize(at('p1')));
        const { stamp } = (await readHistoryFile(file))!;
        expect(await readHistoryFile(file, { since: stamp })).toBeNull();
        fs.rmSync(file);
        const gone = { records: [], stamp: null };
        expect(await readHistoryFile(file, { since: stamp })).toEqual(gone);
        expect(await readHistoryFile(file, { since: null })).toBeNull();
    });
});

describe('a link in place of a history file', () => {
    afterEach(() => {
        vi.doUnmock('node:fs');
        vi.resetModules();
    });

    it.each([
        ['has', fs.constants.O_NOFOLLOW],
        ['lacks', undefined],
    ])(
        'is not written through where the system %s a flag that refuses one',
        async (_, O_NOFOLLOW) => {
            const constants = { ...fs.constants, O_NOFOLLOW };
            vi.resetModules();
            vi.doMock('node:fs', () => ({ default: { ...fs, constants } }));
            const files = await import('../historyFiles');
            const outside = path.join(path.dirname(file), 'outside');
            fs.symlinkSync(outside, file);
            await expect(files.appendLines(file, 'a\n')).rejects.toThrow();
            expect(fs.existsSync(outside)).toBe(false);
            fs.writeFileSync(outside, serialize(at('p1')));
            await expect(files.appendLines(file, 'a\n')).rejects.toThrow();
            expect(fs.readFileSync(outside, 'utf8')).toBe(serialize(at('p1')));
            expect((await files.readHistoryFile(file))!.records).toEqual([]);
        },
    );
});

describe('the stamp after an append', () => {
    it('is the file’s, unless it holds lines of another writer still to be read', async () => {
        const first = await appendLines(file, serialize(at('p1')));
        const known = stampAfterAppend(null, first);
        expect(await readHistoryFile(file, { since: known })).toBeNull();

        fs.appendFileSync(file, serialize(at('theirs')));
        const second = await appendLines(file, serialize(at('p2')));
        const stale = stampAfterAppend(known, second);
        const read = await readHistoryFile(file, { since: stale });
        expect(read!.records).toHaveLength(3);
    });
});
