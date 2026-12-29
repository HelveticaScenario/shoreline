import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryView } from '../../../shared/historyTypes';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { localHistory, type HistoryMarker } from '../historyAccess';
import { registerHistoryIpc } from '../historyIpc';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines } from '../historyRecords';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';
import { historiesOf } from './historiesFixture';

let root: string;
let file: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-ipc-'));
    file = path.join(root, 'song.sl');
    fs.writeFileSync(file, 'bass: $saw("c2")');
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

type Handler = (...args: unknown[]) => Promise<unknown>;

/** The registered `HISTORY_*` handlers over a recorder, and `play`, which lands a run of the file. */
async function setup(options: { guest?: HistoryMarker } = {}) {
    const { land, playedRuns, record } = playedRunsWithEngine();
    const recorder = new HistoryRecorder({
        playedRuns,
        transport: () => ({ bar: 2, bpm: 100 }),
    });
    const changed: string[] = [];
    const store = new HistoryStore(root, {
        onChanged: (filePath) => changed.push(filePath),
    });
    recorder.setStore(historiesOf(store));
    const handlers = new Map<string, Handler>();
    registerHistoryIpc(
        (channel, handler) => handlers.set(channel, handler as Handler),
        localHistory(recorder),
        () => options.guest ?? null,
        () => 'Hana',
    );
    let updateId = 0;
    const play = async (source: string) => {
        updateId += 1;
        recorder.noteSubmitted(updateId, { filePath: file, sourceId: 'song' });
        record('song', source, updateId);
        land(updateId);
        playedRuns.check();
        await recorder.flush();
    };
    const call = (channel: string, ...args: unknown[]) =>
        handlers.get(channel)!(...args);
    const view = async () => (await call('HISTORY_GET', file)) as HistoryView;
    const records = async () =>
        parseLines(
            fs.readFileSync(
                historyFilePath(
                    path.join(root, '.shoreline'),
                    (await store.open(file))!.historyId,
                ),
                'utf8',
            ),
        );
    /** The id of the update that played `source`. */
    const idOf = async (source: string) =>
        (await records()).find((r) => r.t === 'u' && r.src === source)!.id;
    return { call, changed, idOf, play, recorder, records, view };
}

describe('reading a history', () => {
    it('starts none for a patch never played', async () => {
        const { recorder, view } = await setup();
        expect(await view()).toBeNull();
        await recorder.flush();
        expect(fs.existsSync(path.join(root, '.shoreline'))).toBe(false);
    });

    it('lists updates and what sounds', async () => {
        const { call, changed, idOf, play, view } = await setup();
        await play('bass: $saw("c2")');
        await play('bass: $saw("c3")');

        const { rows, sounding } = await view();
        const [first, second] = [
            await idOf('bass: $saw("c2")'),
            await idOf('bass: $saw("c3")'),
        ];
        expect(rows.map(({ id, prev }) => [id, prev])).toEqual([
            [first, null],
            [second, first],
        ]);
        expect(rows[1]).toMatchObject({
            bar: 2,
            bpm: 100,
            facets: ['bass: saw argument "c3"'],
            labels: [],
            starred: false,
        });
        expect(sounding).toBe(second);
        expect(await call('HISTORY_SOURCE', file, second)).toBe(
            'bass: $saw("c3")',
        );
        expect(await call('HISTORY_SOURCE', file, 'missing')).toBeNull();
        expect(changed).toContain(file);
    });

    it('has no history for a file outside the workspace', async () => {
        const { call } = await setup();
        expect(
            await call('HISTORY_GET', path.join(os.tmpdir(), 'x.sl')),
        ).toBeNull();
    });
});

describe('tagging', () => {
    it('stars, labels and renames labels', async () => {
        const { call, idOf, play, view } = await setup();
        await play('bass: $saw("c3")');
        const update = { id: await idOf('bass: $saw("c3")') };
        const row = async (id: string) =>
            (await view()).rows.find((r) => r.id === id)!;

        await call('HISTORY_TAG', file, {
            kind: 'star',
            node: update.id,
            op: 'set',
        });
        await call('HISTORY_TAG', file, {
            kind: 'label',
            name: 'drop',
            node: update.id,
            op: 'set',
        });
        await call('HISTORY_TAG', file, {
            kind: 'label',
            name: 'drop',
            node: update.id,
            op: 'rename',
            to: 'big drop',
        });
        expect(await row(update.id)).toMatchObject({
            labels: ['big drop'],
            starred: true,
        });

        await call('HISTORY_TAG', file, {
            kind: 'star',
            node: update.id,
            op: 'del',
        });
        expect(await row(update.id)).toMatchObject({
            labels: ['big drop'],
            starred: false,
        });
    });

    it('refuses a malformed edit or an update the history lacks', async () => {
        const { call } = await setup();
        await expect(
            call('HISTORY_TAG', file, {
                kind: 'label',
                name: '   ',
                node: 'x',
                op: 'set',
            }),
        ).rejects.toThrow();
        await expect(
            call('HISTORY_TAG', file, {
                kind: 'star',
                node: 'missing',
                op: 'set',
            }),
        ).rejects.toThrow('No such history update');
    });
});

describe('starring what plays', () => {
    it('stars it once, by the player who did', async () => {
        const { call, idOf, play, records } = await setup();
        expect(await call('HISTORY_STAR', file, 'x')).toEqual({
            star: 'none',
            unplayed: false,
        });
        await play('bass: $saw("c3")');
        for (const code of ['bass: $saw("c3")', 'newer']) {
            expect(await call('HISTORY_STAR', file, code)).toEqual({
                star: 'set',
                unplayed: code === 'newer',
            });
        }
        expect((await records()).filter((r) => r.t === 'tag')).toEqual([
            expect.objectContaining({
                by: 'Hana',
                kind: 'star',
                node: await idOf('bass: $saw("c3")'),
                op: 'set',
            }),
        ]);
    });
});

describe('restoring', () => {
    it('attaches the next run to the update', async () => {
        const { call, idOf, play, records } = await setup();
        await play('bass: $saw("c2")');
        await play('bass: $saw("c3")');
        const first = await idOf('bass: $saw("c2")');

        expect(await call('HISTORY_RESTORE', file, first)).toBe(
            'bass: $saw("c2")',
        );
        await play('bass: $saw("e2")');
        expect(
            (await records()).find((r) => r.t === 'u' && r.src.includes('e2')),
        ).toMatchObject({ prev: first });
        expect(await call('HISTORY_RESTORE', file, 'missing')).toBeNull();
    });
});

describe('on a session guest', () => {
    it('reads and marks the host’s history and restores nothing', async () => {
        const hostView: HistoryView = { rows: [], sounding: null };
        const tag = vi.fn(async () => {});
        const guest: HistoryMarker = {
            source: async () => 'from host',
            star: async () => ({ star: 'waiting', unplayed: true }),
            tag,
            view: async () => hostView,
        };
        const { call } = await setup({ guest });
        expect(await call('HISTORY_GET', file)).toBe(hostView);
        expect(await call('HISTORY_SOURCE', file, 'n')).toBe('from host');
        expect(await call('HISTORY_STAR', file, 'x')).toEqual({
            star: 'waiting',
            unplayed: true,
        });
        const edit = { kind: 'star', node: 'n', op: 'del' };
        await call('HISTORY_TAG', file, edit);
        expect(tag).toHaveBeenCalledWith(file, edit, 'Hana');
        for (const channel of [
            'HISTORY_RESTORE',
            'HISTORY_UNDO_RESTORE',
            'HISTORY_HOLDS',
        ]) {
            await expect(call(channel, file, 'n')).rejects.toThrow(
                'Only the session host',
            );
        }
    });
});
