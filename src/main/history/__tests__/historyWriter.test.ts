import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseLines, type HistoryRecord } from '../historyRecords';
import {
    HistoryWriter,
    historyFilePath,
    UNION_MERGE_LINE,
} from '../historyWriter';

const path1 = (id: string): HistoryRecord => ({
    id,
    path: `${id}.sl`,
    t: 'path',
    ts: 1,
});

let dir: string;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-writer-'));
});
afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dir, { force: true, recursive: true });
});

const read = (historyId: string) =>
    fs.readFileSync(historyFilePath(dir, historyId), 'utf8');

describe('HistoryWriter', () => {
    it('appends a batch every 300 ms as one write', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const appended = vi.fn();
        const writer = new HistoryWriter(dir, appended);
        writer.append('root', path1('a'));
        writer.append('root', path1('b'));
        expect(fs.existsSync(historyFilePath(dir, 'root'))).toBe(false);

        await vi.advanceTimersByTimeAsync(300);
        await writer.flush();
        expect(parseLines(read('root')).map((r) => r.id)).toEqual(['a', 'b']);
        const size = Buffer.byteLength(read('root'));
        expect(appended.mock.calls).toEqual([
            [
                'root',
                {
                    after: expect.objectContaining({ size }),
                    before: null,
                    written: size,
                },
            ],
        ]);
    });

    it('writes at once on flush, in order, one file per root', async () => {
        const writer = new HistoryWriter(dir);
        writer.append('one', path1('a'));
        writer.append('two', path1('b'));
        const first = writer.flush();
        writer.append('one', path1('c'));
        await writer.flush();
        await first;
        expect(parseLines(read('one')).map((r) => r.id)).toEqual(['a', 'c']);
        expect(parseLines(read('two')).map((r) => r.id)).toEqual(['b']);
    });

    it('starts on a new line after a torn last line', async () => {
        const file = historyFilePath(dir, 'root');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
            file,
            '{"t":"path","id":"a","ts":1,"path":"a.sl"}\n{"t":"pa',
        );
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('b'));
        await writer.flush();
        writer.append('root', path1('c'));
        await writer.flush();
        expect(parseLines(read('root')).map((r) => r.id)).toEqual([
            'a',
            'b',
            'c',
        ]);
        expect(read('root').split('\n')).toHaveLength(5);
    });

    it('creates .gitattributes with the union line once', async () => {
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('a'));
        await writer.flush();
        writer.append('root', path1('b'));
        await writer.flush();
        expect(fs.readFileSync(path.join(dir, '.gitattributes'), 'utf8')).toBe(
            `${UNION_MERGE_LINE}\n`,
        );
    });

    it('completes a .gitattributes that lacks the union line', async () => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, '.gitattributes'), '*.wav binary');
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('a'));
        await writer.flush();
        const second = new HistoryWriter(dir);
        second.append('root', path1('b'));
        await second.flush();
        expect(fs.readFileSync(path.join(dir, '.gitattributes'), 'utf8')).toBe(
            `*.wav binary\n${UNION_MERGE_LINE}\n`,
        );
    });

    it.each(['a folder', 'a link'])(
        'writes histories beside a .gitattributes that is %s',
        async (kind) => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const attributes = path.join(dir, '.gitattributes');
            const outside = path.join(dir, 'outside');
            fs.writeFileSync(outside, 'mine');
            if (kind === 'a folder') {
                fs.mkdirSync(attributes);
            } else {
                fs.symlinkSync(outside, attributes);
            }
            const writer = new HistoryWriter(dir);
            for (const id of ['a', 'b']) {
                writer.append('root', path1(id));
                await writer.flush();
            }
            expect(parseLines(read('root')).map((r) => r.id)).toEqual([
                'a',
                'b',
            ]);
            expect(fs.readFileSync(outside, 'utf8')).toBe('mine');
            expect(warn).toHaveBeenCalledOnce();
            warn.mockRestore();
        },
    );

    it('writes nothing through a link in place of a history', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const outside = path.join(dir, 'outside');
        fs.writeFileSync(outside, 'mine');
        fs.mkdirSync(path.join(dir, 'history'));
        fs.symlinkSync(outside, historyFilePath(dir, 'root'));
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('a'));
        await writer.flush();
        expect(fs.readFileSync(outside, 'utf8')).toBe('mine');
        await writer.remove('root');
        warn.mockRestore();
    });

    it('writes back only the records the file still lacks', async () => {
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('a'));
        await writer.flush();
        writer.writeBack('root', [path1('a'), path1('b')]);
        writer.append('root', path1('c'));
        await writer.flush();
        expect(parseLines(read('root')).map((r) => r.id)).toEqual([
            'a',
            'b',
            'c',
        ]);
    });

    it('logs a failed write once and writes it, ahead of later records, once it can', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const blocker = path.join(dir, 'history');
        fs.writeFileSync(blocker, 'a file, not a folder');
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('a'));
        await expect(writer.flush()).resolves.toBeUndefined();
        writer.append('root', path1('b'));
        await writer.flush();
        expect(warn).toHaveBeenCalledOnce();
        expect(writer.pending('root').map((r) => r.id)).toEqual(['a', 'b']);

        fs.rmSync(blocker);
        writer.append('root', path1('c'));
        await vi.advanceTimersByTimeAsync(5_000);
        await writer.flush();
        expect(parseLines(read('root')).map((r) => r.id)).toEqual([
            'a',
            'b',
            'c',
        ]);
        expect(writer.pending('root')).toEqual([]);
        warn.mockRestore();
    });

    it('lists the records not yet on disk', async () => {
        const writer = new HistoryWriter(dir);
        writer.append('root', path1('a'));
        const flushed = writer.flush();
        writer.append('root', path1('b'));
        expect(writer.pending('root').map((r) => r.id)).toEqual(['a', 'b']);
        await flushed;
        await writer.flush();
        expect(writer.pending('root')).toEqual([]);
    });
});
