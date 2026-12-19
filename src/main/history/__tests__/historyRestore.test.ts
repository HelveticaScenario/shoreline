import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    ledgerWithEngine,
    recordWhole,
} from '../../__tests__/updateLedgerFixture';
import { localHistory } from '../historyAccess';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines, type UpdateRecord } from '../historyRecords';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';

const ROOT_TEXT = 'bass: $saw("c2")';

let root: string;
let file: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-restore-'));
    file = path.join(root, 'song.sl');
    fs.writeFileSync(file, ROOT_TEXT);
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

function setup() {
    const { engine, ledger } = ledgerWithEngine();
    const recorder = new HistoryRecorder({
        ledger,
        transport: () => ({ bar: 1, bpm: 120 }),
    });
    const store = new HistoryStore(root);
    recorder.setStore(store);
    const access = localHistory(recorder);
    let nextId = 0;
    const submit = (source: string) => {
        nextId += 1;
        recorder.noteSubmitted(nextId, { filePath: file, sourceId: 'song' });
        recordWhole(ledger, 'song', source, nextId);
        return nextId;
    };
    const land = async (id: number) => {
        engine.settle(id, 'applied');
        ledger.played();
        await recorder.flush();
    };
    const tweak = (text: string) =>
        recorder.controlEdit({ key: 'cut' }, () =>
            ledger.revise(({ snapshots }) => ({ snapshots, source: text })),
        );
    const updates = async (): Promise<UpdateRecord[]> => {
        await recorder.flush();
        const { rootId } = (await store.open(file))!;
        return parseLines(
            fs.readFileSync(
                historyFilePath(path.join(root, '.shoreline'), rootId),
                'utf8',
            ),
        ).filter((r): r is UpdateRecord => r.t === 'u');
    };
    const idOf = async (src: string) =>
        (await updates()).find((u) => u.src === src)!.id;
    return { access, idOf, land, submit, tweak, updates };
}

const parentOf = (all: UpdateRecord[], src: string) =>
    all.find((u) => u.src === src)!.p;

describe('restoring a node while another plays', () => {
    it('keeps what plays the parent of its control edits until a later run lands', async () => {
        const { access, idOf, land, submit, tweak, updates } = setup();
        await land(submit('bass: $saw("c3")'));
        const rootId = await idOf(ROOT_TEXT);
        const playing = await idOf('bass: $saw("c3")');

        await access.restore(file, rootId, null);
        expect((await access.view(file))!.head).toBe(rootId);
        tweak('bass: $saw("c3") // tweaked');
        await land(submit('bass: $saw("e2")'));

        const all = await updates();
        expect(parentOf(all, 'bass: $saw("c3") // tweaked')).toEqual([playing]);
        expect(parentOf(all, 'bass: $saw("e2")')).toEqual([rootId]);
    });

    it('follows what plays with a run submitted before the restore that lands after it', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await land(submit('bass: $saw("c3")'));
        const rootId = await idOf(ROOT_TEXT);
        const playing = await idOf('bass: $saw("c3")');

        const queued = submit('bass: $saw("d3")');
        await access.restore(file, rootId, null);
        await land(queued);
        await land(submit('bass: $saw("e2")'));

        const all = await updates();
        expect(parentOf(all, 'bass: $saw("d3")')).toEqual([playing]);
        expect(parentOf(all, 'bass: $saw("e2")')).toEqual([rootId]);
    });
});

describe('a control update still taking edits', () => {
    it('is listed and sounding, and its text is never stashed as unsaved', async () => {
        const { access, idOf, land, submit, tweak, updates } = setup();
        await land(submit('bass: $saw("c3")'));
        const rootId = await idOf(ROOT_TEXT);
        tweak('bass: $saw("c3") // tweaked');

        const view = (await access.view(file))!;
        expect(view.rows.map((r) => r.id)).toContain(view.sounding);
        expect(await access.source(file, view.sounding!)).toBe(
            'bass: $saw("c3") // tweaked',
        );

        await access.restore(file, rootId, 'bass: $saw("c3") // tweaked');
        await access.restore(file, rootId, 'bass: $saw("g1")');
        const saves = (await access.view(file))!.rows.filter(
            (r) => r.kind === 'save',
        );
        expect(saves).toHaveLength(1);
        expect(await access.source(file, saves[0].id)).toBe('bass: $saw("g1")');
        expect((await updates()).map((u) => u.id)).toContain(view.sounding);
    });
});
