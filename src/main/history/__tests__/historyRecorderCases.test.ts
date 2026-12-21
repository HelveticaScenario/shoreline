import { describe, expect, it } from 'vitest';
import {
    assembleSnapshots,
    playedRunsWithEngine,
    sliderText,
    snapshotsOf,
} from '../../__tests__/playedRunsFixture';
import { HistoryRecorder } from '../historyRecorder';
import type { HistoryRecorderDeps } from '../historyRecorderTypes';
import { MemoryStore } from './historyRecorderModel';

const FILE = '/ws/a.sl';
const BASE = { bass: 'b=0', 'const:cut': sliderText('cut', 0) };
const DISK = new Map([[FILE, assembleSnapshots(snapshotsOf(BASE))]]);
const NAMES: Record<string, string> = { ana: 'Ana', bo: 'Bo' };

function setup(deps: Partial<HistoryRecorderDeps> = {}) {
    const {
        land: landRun,
        moveSlider,
        playedRuns,
        submit,
    } = playedRunsWithEngine();
    const store = new MemoryStore(DISK);
    const recorder = new HistoryRecorder({
        peerName: (id) => NAMES[id],
        playedRuns,
        transport: () => ({ bar: 1, bpm: 120 }),
        ...deps,
    });
    recorder.setStore(store);
    let nextId = 1;
    /** Submits a whole run of `texts` from `sourceId`'s buffer; returns its id. */
    const run = (
        texts: Record<string, string>,
        options: { sourceId?: string; file?: string; senderId?: string } = {},
    ) => {
        const id = nextId++;
        const sourceId = options.sourceId ?? 'a';
        recorder.noteSubmitted(id, {
            filePath: 'file' in options ? options.file : FILE,
            senderId: options.senderId,
            sourceId,
        });
        submit(id, snapshotsOf(texts), sourceId);
        return id;
    };
    const land = (id: number) => {
        landRun(id);
        playedRuns.played();
    };
    /** Moves the `cut` slider to `value`, keyed `key`. */
    const control = (key: string | null, value: number, senderId?: string) =>
        recorder.controlEdit({ key, senderId }, () => moveSlider('cut', value));
    const written = async () => {
        await recorder.flush();
        return store.written('u');
    };
    return { control, land, landRun, recorder, run, store, written };
}

describe('HistoryRecorder', () => {
    it.each([
        ['a slider', 'cut'],
        ['an edit that leaves audio alone', null],
    ])(
        'records a run that lands during %s as a run of its own',
        async (_case, key) => {
            const { control, landRun, run, written } = setup();
            const id = run({ ...BASE, bass: 'b=1' });
            landRun(id);
            control(key, 1);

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

    it('writes a run that landed just before a flush', async () => {
        const { landRun, run, written } = setup();
        landRun(run({ ...BASE, bass: 'b=1' }));
        expect(await written()).toHaveLength(1);
    });

    it('credits a control update to the peer who moved the control', async () => {
        const { control, land, recorder, run, store } = setup();
        land(run({ ...BASE, bass: 'b=1' }, { senderId: 'ana' }));
        control('cut', 1, 'bo');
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
        recorder.noteUntitledSaved('untitled-1', FILE);
        recorder.noteSave(FILE, playing);
        control('cut', 1);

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

    it('records what an untitled buffer plays into the file it was saved as after edits', async () => {
        const { control, land, recorder, run, written } = setup();
        const edited = { ...BASE, bass: 'b=1' };
        land(run(edited, { file: undefined, sourceId: 'untitled-1' }));
        recorder.noteUntitledSaved('untitled-1', FILE);
        recorder.noteSave(FILE, assembleSnapshots(snapshotsOf(BASE)));
        control('cut', 1);

        expect(await written()).toEqual([
            expect.objectContaining({
                parent: 'root',
                src: assembleSnapshots(snapshotsOf(edited)),
            }),
            expect.objectContaining({ control: true, parent: 0 }),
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
});
