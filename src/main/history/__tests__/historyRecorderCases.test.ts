import { describe, expect, it } from 'vitest';
import { assembleSnapshots } from '../../dsl/slotRegistry';
import {
    ledgerWithEngine,
    snapshotsOf,
    submit,
} from '../../__tests__/updateLedgerFixture';
import { HistoryRecorder } from '../historyRecorder';
import type { HistoryRecorderDeps } from '../historyRecorderTypes';
import { MemoryStore } from './historyRecorderModel';

const FILE = '/ws/a.sl';
const BASE = { bass: 'b=0', cut: 'c=0' };
const DISK = new Map([[FILE, assembleSnapshots(snapshotsOf(BASE))]]);
const NAMES: Record<string, string> = { ana: 'Ana', bo: 'Bo' };

function setup(deps: Partial<HistoryRecorderDeps> = {}) {
    const { engine, ledger } = ledgerWithEngine();
    const store = new MemoryStore(DISK);
    const recorder = new HistoryRecorder({
        ledger,
        peerName: (id) => NAMES[id],
        transport: () => ({ bar: 1, bpm: 120 }),
        ...deps,
    });
    recorder.setStore(store);
    let nextId = 1;
    /** Submits a whole run of `texts` from `sourceId`'s buffer; returns its id. */
    const run = (
        texts: Record<string, string>,
        options: {
            sourceId?: string;
            file?: string;
            senderId?: string;
            songCue?: true;
        } = {},
    ) => {
        const id = nextId++;
        const sourceId = options.sourceId ?? 'a';
        recorder.noteSubmitted(id, {
            filePath: 'file' in options ? options.file : FILE,
            senderId: options.senderId,
            sourceId,
            ...(options.songCue ? { songCue: true } : {}),
        });
        submit(ledger, id, snapshotsOf(texts), 'all', sourceId);
        return id;
    };
    const land = (id: number) => {
        engine.settle(id, 'applied');
        ledger.played();
    };
    /** A live edit of the `cut` slot to `text`, keyed `key`. */
    const control = (key: string | null, text: string, senderId?: string) =>
        recorder.controlEdit({ key, senderId }, () =>
            ledger.revise(({ snapshots }) => {
                const next = new Map(snapshots);
                next.set('cut', { ...snapshots.get('cut')!, sourceText: text });
                return { snapshots: next, source: assembleSnapshots(next) };
            }),
        );
    const written = async () => {
        await recorder.flush();
        return store.written('u');
    };
    return { control, engine, land, ledger, recorder, run, store, written };
}

describe('HistoryRecorder', () => {
    it.each([
        ['a slider', 'cut'],
        ['an edit that leaves audio alone', null],
    ])(
        'records a run that lands during %s as a run of its own',
        async (_case, key) => {
            const { control, engine, run, written } = setup();
            const id = run({ ...BASE, bass: 'b=1' });
            engine.settle(id, 'applied');
            control(key, 'c=1');

            const updates = await written();
            expect(updates[0]).toMatchObject({
                control: false,
                parent: 'root',
                src: assembleSnapshots(snapshotsOf({ ...BASE, bass: 'b=1' })),
            });
            expect(updates.slice(1)).toEqual(
                key === null
                    ? []
                    : [expect.objectContaining({ control: true, parent: 0 })],
            );
        },
    );

    it('credits a control update to the peer who moved the control', async () => {
        const { control, land, recorder, run, store } = setup();
        land(run({ ...BASE, bass: 'b=1' }, { senderId: 'ana' }));
        control('cut', 'c=1', 'bo');
        await recorder.flush();
        const records = store.records();
        expect(
            records.filter((r) => r.t === 'u').map((r) => 'by' in r && r.by),
        ).toEqual(['Ana', 'Bo']);
    });

    it('records an untitled buffer saved as it plays into the file it became', async () => {
        const { control, land, recorder, run, store, written } = setup();
        const playing = assembleSnapshots(snapshotsOf(BASE));
        land(run(BASE, { file: undefined, sourceId: 'untitled-1' }));
        recorder.noteSave(FILE, playing);
        control('cut', 'c=1');

        expect(await written()).toEqual([
            expect.objectContaining({
                control: true,
                file: FILE,
                parent: 'root',
            }),
        ]);
        expect(store.written('s')).toEqual([
            expect.objectContaining({ src: playing, u: 'root' }),
        ]);
    });

    it('keeps an update whose facet summary fails, so the next names a parent on disk', async () => {
        const { land, run, written } = setup({
            resolveParamName: () => {
                throw new Error('no schemas');
            },
        });
        land(run({ ...BASE, bass: 'b=1' }));
        land(run({ ...BASE, bass: 'b=2' }));
        const updates = await written();
        expect(updates.map((u) => u.parent)).toEqual(['root', 0]);
    });

    it("records no update for a song's cue, and the next run against the head it follows", async () => {
        const { land, run, written } = setup();
        land(run({ ...BASE, bass: 'b=1' }));
        land(run({ ...BASE, bass: 'b=9' }, { songCue: true }));
        land(run({ ...BASE, bass: 'b=2' }));
        const updates = await written();
        expect(updates.map((u) => [u.parent, u.src])).toEqual([
            ['root', assembleSnapshots(snapshotsOf({ ...BASE, bass: 'b=1' }))],
            [0, assembleSnapshots(snapshotsOf({ ...BASE, bass: 'b=2' }))],
        ]);
    });
});
