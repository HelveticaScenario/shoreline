import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import {
    ledgerWithEngine,
    recordWhole,
} from '../../__tests__/updateLedgerFixture';
import { localHistory, type HistoryReader } from '../historyAccess';
import { registerHistoryIpc } from '../historyIpc';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines } from '../historyRecords';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';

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
async function setup(options: { guest?: HistoryReader } = {}) {
    const { engine, ledger } = ledgerWithEngine();
    const recorder = new HistoryRecorder({
        ledger,
        transport: () => ({ bar: 2, bpm: 100 }),
    });
    const changed: string[] = [];
    const store = new HistoryStore(root, {
        onChanged: (filePath) => changed.push(filePath),
    });
    recorder.setStore(store);
    const handlers = new Map<string, Handler>();
    registerHistoryIpc(
        (channel, handler) => handlers.set(channel, handler as Handler),
        localHistory(recorder),
        () => options.guest ?? null,
    );
    let updateId = 0;
    const play = async (source: string) => {
        updateId += 1;
        recorder.noteSubmitted(updateId, { filePath: file, sourceId: 'song' });
        recordWhole(ledger, 'song', source, updateId);
        engine.settle(updateId, 'applied');
        ledger.played();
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
                    (await store.open(file))!.rootId,
                ),
                'utf8',
            ),
        );
    /** The view's root, its newest other update and its newest save. */
    const nodes = async () => {
        const { rows } = await view();
        const newest = (keep: (row: HistoryRow) => boolean) =>
            rows.filter(keep).sort((a, b) => b.ts - a.ts)[0];
        return {
            rootNode: newest((r) => r.kind === 'update' && !r.parents.length),
            save: newest((r) => r.kind === 'save'),
            update: newest((r) => r.kind === 'update' && !!r.parents.length),
        };
    };
    return { call, changed, nodes, play, recorder, records, view };
}

describe('reading a history', () => {
    it('lists updates and saves, with what sounds and the heads', async () => {
        const { call, changed, nodes, play, recorder, view } = await setup();
        await play('bass: $saw("c3")');
        recorder.noteSave(file, 'bass: $saw("c3")');
        await recorder.flush();

        const { head, rows, saveHead, sounding } = await view();
        expect(rows).toHaveLength(3);
        const { rootNode, save, update } = await nodes();
        expect(update).toMatchObject({
            bar: 2,
            bpm: 100,
            facets: ['bass: saw.0 "c3"'],
            labels: [],
            parents: [rootNode.id],
            scenes: [],
            starred: false,
        });
        expect(save.update).toBe(update.id);
        expect({ head, saveHead, sounding }).toEqual({
            head: update.id,
            saveHead: save.id,
            sounding: update.id,
        });
        expect(await call('HISTORY_SOURCE', file, update.id)).toBe(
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
    it('stars, labels, renames labels and moves scene names', async () => {
        const { call, nodes, play, view } = await setup();
        await play('bass: $saw("c3")');
        const { rootNode, update } = await nodes();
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
        await call('HISTORY_TAG', file, {
            kind: 'scene',
            name: 'intro',
            node: rootNode.id,
            op: 'set',
        });
        await call('HISTORY_TAG', file, {
            kind: 'scene',
            name: 'intro',
            node: update.id,
            op: 'set',
        });
        expect(await row(update.id)).toMatchObject({
            labels: ['big drop'],
            scenes: ['intro'],
            starred: true,
        });
        expect((await row(rootNode.id)).scenes).toEqual([]);

        await call('HISTORY_TAG', file, {
            kind: 'scene',
            name: 'intro',
            op: 'del',
        });
        await call('HISTORY_TAG', file, {
            kind: 'star',
            node: update.id,
            op: 'del',
        });
        expect(await row(update.id)).toMatchObject({
            labels: ['big drop'],
            scenes: [],
            starred: false,
        });
    });

    it('refuses a malformed edit or a node the history lacks', async () => {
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
        ).rejects.toThrow('No such history node');
    });
});

describe('restoring', () => {
    it('keeps unsaved edits as a stash, then attaches the next run and save to the node', async () => {
        const { call, play, recorder, records, view } = await setup();
        await play('bass: $saw("c3")');
        recorder.noteSave(file, 'bass: $saw("c3")');
        await play('bass: $saw("c4")');
        await recorder.flush();
        const before = await view();
        const rootNode = before.rows.find(
            (r) => r.kind === 'update' && r.parents.length === 0,
        )!;
        const firstSave = before.rows.find((r) => r.kind === 'save')!;

        expect(
            await call('HISTORY_RESTORE', file, rootNode.id, 'bass: $saw('),
        ).toBe('bass: $saw("c2")');
        const stash = (await records()).find((r) => r.t === 's' && r.stash);
        expect(stash).toMatchObject({ prev: firstSave.id, src: 'bass: $saw(' });
        const restored = await view();
        expect(restored.head).toBe(rootNode.id);
        expect(restored.saveHead).toBe(firstSave.id);

        await play('bass: $saw("e2")');
        recorder.noteSave(file, 'bass: $saw("e2")');
        await recorder.flush();
        const after = await records();
        expect(
            after.find((r) => r.t === 'u' && r.src.includes('e2')),
        ).toMatchObject({ p: [rootNode.id] });
        expect(
            after.find((r) => r.t === 's' && r.src.includes('e2')),
        ).toMatchObject({ prev: firstSave.id });
    });

    it('restores a save with the update playing its text, and no stash when none is given', async () => {
        const { call, play, recorder, records, view } = await setup();
        await play('bass: $saw("c3")');
        recorder.noteSave(file, 'bass: $saw("c3")');
        await play('bass: $saw("c4")');
        await recorder.flush();
        const save = (await view()).rows.find((r) => r.kind === 'save')!;

        expect(await call('HISTORY_RESTORE', file, save.id, null)).toBe(
            'bass: $saw("c3")',
        );
        expect((await records()).filter((r) => r.t === 's')).toHaveLength(1);
        expect((await view()).head).toBe(save.update);
        expect(await call('HISTORY_RESTORE', file, 'missing', null)).toBeNull();
    });
});

describe('on a session guest', () => {
    it('reads the host’s history and refuses to change it', async () => {
        const hostView: HistoryView = {
            head: null,
            rows: [],
            saveHead: null,
            sounding: null,
        };
        const guest: HistoryReader = {
            source: async () => 'from host',
            view: async () => hostView,
        };
        const { call } = await setup({ guest });
        expect(await call('HISTORY_GET', file)).toBe(hostView);
        expect(await call('HISTORY_SOURCE', file, 'n')).toBe('from host');
        await expect(
            call('HISTORY_TAG', file, { kind: 'star', node: 'n', op: 'set' }),
        ).rejects.toThrow('Only the session host');
        await expect(call('HISTORY_RESTORE', file, 'n', null)).rejects.toThrow(
            'Only the session host',
        );
    });
});
