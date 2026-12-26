import { describe, expect, it, vi } from 'vitest';
import {
    playedRunsWithEngine,
    sliderText,
} from '../../__tests__/playedRunsFixture';
import { HistoryRecorder } from '../historyRecorder';
import type { HistoryRecorderDeps } from '../historyRecorderTypes';
import { MemoryStore } from './historyRecorderModel';

const FILE = '/ws/a.sl';
const BASE = { bass: 'b=0', 'const:cut': sliderText('cut', 0) };
const sourceOf = (texts: Record<string, string>) =>
    Object.values(texts).join('\n');

function setup(deps: Partial<HistoryRecorderDeps> = {}) {
    const {
        cancel,
        land: landRun,
        moveSlider,
        playedRuns,
        record,
    } = playedRunsWithEngine();
    const store = new MemoryStore();
    const recorder = new HistoryRecorder({
        playedRuns,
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
        } = {},
    ) => {
        const id = nextId++;
        const sourceId = options.sourceId ?? 'a';
        recorder.noteSubmitted(id, {
            filePath: 'file' in options ? options.file : FILE,
            senderId: options.senderId,
            sourceId,
        });
        record(sourceId, sourceOf(texts), id);
        return id;
    };
    const land = (id: number) => {
        landRun(id);
        playedRuns.check();
    };
    /** Moves the `cut` slider to `value`, keyed `key`. */
    const control = (key: string | null, value: number, by?: string) =>
        recorder.controlEdit({ by, key }, () => moveSlider('cut', value));
    const written = async () => {
        await recorder.flush();
        return store.updates();
    };
    return {
        cancel,
        control,
        land,
        landRun,
        recorder,
        run,
        store,
        written,
    };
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
                parent: null,
                src: sourceOf({ ...BASE, bass: 'b=1' }),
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

    it('stamps a node after the one it follows when the clock runs back', async () => {
        const { land, recorder, run, store } = setup();
        const clock = vi.spyOn(Date, 'now');
        clock.mockReturnValue(5_000);
        land(run({ ...BASE, bass: 'b=1' }));
        clock.mockReturnValue(1_000);
        land(run({ ...BASE, bass: 'b=2' }));
        await recorder.star(FILE, '', undefined);
        clock.mockRestore();
        await recorder.flush();
        expect(store.records().map(({ t, ts }) => [t, ts])).toEqual([
            ['u', 5_000],
            ['u', 5_001],
            ['tag', 5_002],
        ]);
    });

    it('moves what an untitled buffer played into the file it is saved as', async () => {
        const { control, land, recorder, run, written } = setup();
        land(run(BASE, { file: undefined, sourceId: 'untitled-1' }));
        await recorder.star('untitled-1', '', undefined);
        recorder.noteUntitledSaved('untitled-1', FILE);
        control('cut', 1);

        expect(await written()).toEqual([
            expect.objectContaining({
                file: FILE,
                parent: null,
                src: sourceOf(BASE),
                starred: true,
            }),
            expect.objectContaining({ control: true, file: FILE, parent: 0 }),
        ]);
    });

    it.each([
        ['saved to a file', true],
        ['closed unsaved', false],
    ])(
        'keeps what a buffer since %s played out of the history of a new one with its id',
        async (_case, saved) => {
            const { land, recorder, run, written } = setup();
            land(run(BASE, { file: undefined, sourceId: 'untitled-1' }));
            if (saved) {
                recorder.noteUntitledSaved('untitled-1', '/ws/b.sl');
            }
            recorder.noteUntitledClosed('untitled-1');
            land(
                run(
                    { ...BASE, bass: 'b=1' },
                    { file: undefined, sourceId: 'untitled-1' },
                ),
            );
            const files = (await written()).map(({ file }) => file);
            expect(files.at(0)).toBe(saved ? '/ws/b.sl' : 'untitled-1');
            expect(files.at(-1)).toBe('untitled-1');
        },
    );

    it('keeps a control moved in a saved buffer out of the history of the next one with its id', async () => {
        const { cancel, control, land, recorder, run, written } = setup();
        land(run(BASE, { file: undefined, sourceId: 'untitled-1' }));
        recorder.noteUntitledSaved('untitled-1', FILE);
        const queued = run(
            { bass: 'b=1' },
            { file: undefined, sourceId: 'untitled-1' },
        );
        control('cut', 1);
        cancel(queued);
        control('cut', 2);
        expect(await written()).toEqual([
            expect.objectContaining({ file: FILE, src: sourceOf(BASE) }),
            expect.objectContaining({ control: true, file: FILE, parent: 0 }),
        ]);
    });

    it('gives a new untitled buffer its own history when it plays the code of the one before', async () => {
        const { land, recorder, run, written } = setup();
        const untitled = { file: undefined, sourceId: 'untitled-1' };
        land(run(BASE, untitled));
        recorder.noteUntitledSaved('untitled-1', FILE);
        recorder.noteUntitledClosed('untitled-1');
        land(run(BASE, untitled));
        expect((await written()).map(({ file }) => file)).toEqual([
            FILE,
            'untitled-1',
        ]);
    });

    it.each([
        [
            'untitled buffer saved',
            undefined,
            (recorder: HistoryRecorder) =>
                recorder.noteUntitledSaved('untitled-1', '/ws/new.sl'),
        ],
        [
            'file renamed',
            FILE,
            (recorder: HistoryRecorder) =>
                recorder.notePathMoved(FILE, '/ws/new.sl'),
        ],
    ])(
        'records the run of an %s while it compiles in its new file',
        async (_case, file, move) => {
            const { land, recorder, run, written } = setup();
            let submitted = () => {};
            recorder.noteStarting(
                file ?? 'untitled-1',
                new Promise<void>((resolve) => {
                    submitted = resolve;
                }),
                'untitled-1',
            );
            move(recorder);
            const starring = recorder.star('/ws/new.sl', '', undefined);
            const held = run(BASE, { file, sourceId: 'untitled-1' });
            submitted();
            expect(await starring).toMatchObject({ star: 'waiting' });
            land(held);
            expect(await written()).toEqual([
                expect.objectContaining({ file: '/ws/new.sl', starred: true }),
            ]);
        },
    );

    it('records who sent a run and who moved a control', async () => {
        const { land, recorder, run, store } = setup({
            peerName: (id) => (id === 'gus' ? 'Gus' : undefined),
        });
        land(run(BASE));
        land(run({ ...BASE, bass: 'b=1' }, { senderId: 'gus' }));
        await recorder.star(FILE, '', 'Hana');
        await recorder.flush();
        expect(
            store.records().map((r) => [r.t, 'by' in r ? r.by : undefined]),
        ).toEqual([
            ['u', undefined],
            ['u', 'Gus'],
            ['tag', 'Hana'],
        ]);
    });

    it('keeps two players’ edits of one control apart', async () => {
        const { control, land, run, written } = setup();
        land(run(BASE));
        control('cut', 1, 'Gus');
        control('cut', 2, 'Gus');
        control('cut', 3, 'Hana');
        expect((await written()).map(({ parent }) => parent)).toEqual([
            null,
            0,
            1,
        ]);
    });

    it('writes a control’s move once it has rested for ten seconds', async () => {
        vi.useFakeTimers();
        try {
            const { control, land, run, store } = setup();
            const count = async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
                await store.flush();
                return store.updates().length;
            };
            land(run(BASE));
            control('cut', 3);
            expect(await count(6_000)).toBe(1);
            control('cut', 4);
            expect(await count(9_900)).toBe(1);
            expect(await count(200)).toBe(2);
        } finally {
            vi.useRealTimers();
        }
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
        expect(updates.map((u) => u.parent)).toEqual([null, 0]);
    });
});

describe('starring', () => {
    const NEXT = { ...BASE, bass: 'b=1' };

    it('says when the patch never played', async () => {
        const { recorder, written } = setup();
        expect(await recorder.star(FILE, 'x', undefined)).toEqual({
            star: 'none',
            unplayed: false,
        });
        expect(await written()).toEqual([]);
    });

    it('stars the last update played, saying when the buffer holds newer code', async () => {
        const { land, recorder, run, written } = setup();
        land(run(BASE));
        land(run(NEXT));
        expect(await recorder.star(FILE, sourceOf(NEXT), undefined)).toEqual({
            star: 'set',
            unplayed: false,
        });
        expect(await recorder.star(FILE, 'newer', undefined)).toEqual({
            star: 'set',
            unplayed: true,
        });
        expect((await written()).map(({ starred }) => starred)).toEqual([
            false,
            true,
        ]);
    });

    it('stars the patch named while another plays', async () => {
        const { land, recorder, run, written } = setup();
        land(run(BASE));
        land(run(NEXT, { file: '/ws/b.sl', sourceId: 'b' }));
        await recorder.star(FILE, sourceOf(BASE), undefined);
        expect((await written()).map(({ starred }) => starred)).toEqual([
            true,
            false,
        ]);
    });

    it('stars a run waiting for its bar once it plays', async () => {
        const { land, recorder, run, written } = setup();
        land(run(BASE));
        const held = run(NEXT);
        expect(await recorder.star(FILE, sourceOf(NEXT), undefined)).toEqual({
            star: 'waiting',
            unplayed: false,
        });
        expect((await written()).map(({ starred }) => starred)).toEqual([
            false,
        ]);
        land(held);
        expect((await written()).map(({ starred }) => starred)).toEqual([
            false,
            true,
        ]);
    });

    it('says when the buffer holds a track the run it waits for leaves out', async () => {
        const { recorder, run } = setup();
        run(BASE);
        expect(
            await recorder.star(
                FILE,
                `${sourceOf(BASE)}\nlead: $sine('c5')`,
                undefined,
            ),
        ).toEqual({ star: 'waiting', unplayed: true });
    });

    it('stars nothing when the run it waits for is cancelled', async () => {
        const { cancel, land, recorder, run, written } = setup();
        land(run(BASE));
        const held = run(NEXT);
        await recorder.star(FILE, '', undefined);
        cancel(held);
        land(run({ ...BASE, bass: 'b=2' }));
        expect((await written()).map(({ starred }) => starred)).toEqual([
            false,
            false,
        ]);
    });

    it('waits for a run still compiling', async () => {
        const { land, recorder, run, written } = setup();
        land(run(BASE));
        let submitted = () => {};
        recorder.noteStarting(
            FILE,
            new Promise<void>((resolve) => {
                submitted = resolve;
            }),
        );
        const starring = recorder.star(FILE, sourceOf(NEXT), undefined);
        const held = run(NEXT);
        submitted();
        expect(await starring).toEqual({ star: 'waiting', unplayed: false });
        land(held);
        expect((await written()).map(({ starred }) => starred)).toEqual([
            false,
            true,
        ]);
    });

    it('waits for the newest run when one replaces another still compiling', async () => {
        const { land, recorder, run, written } = setup();
        let replaced = () => {};
        let submitted = () => {};
        recorder.noteStarting(
            FILE,
            new Promise<void>((resolve) => {
                replaced = resolve;
            }),
        );
        const starring = recorder.star(FILE, '', undefined);
        recorder.noteStarting(
            FILE,
            new Promise<void>((resolve) => {
                submitted = resolve;
            }),
        );
        replaced();
        await new Promise((resolve) => {
            setImmediate(resolve);
        });
        const held = run(NEXT);
        submitted();
        expect(await starring).toMatchObject({ star: 'waiting' });
        land(held);
        expect((await written()).map(({ starred }) => starred)).toEqual([true]);
    });

    it('stars the last update played when the run being compiled fails', async () => {
        const { land, recorder, run, written } = setup();
        land(run(BASE));
        recorder.noteStarting(
            FILE,
            Promise.reject(new Error('no such module')),
        );
        expect(await recorder.star(FILE, 'broken', undefined)).toEqual({
            star: 'set',
            unplayed: true,
        });
        expect((await written()).map(({ starred }) => starred)).toEqual([true]);
    });

    it('stars a control edit still taking edits, which later edits then follow', async () => {
        const { control, land, recorder, run, written } = setup();
        land(run(BASE));
        control('cut', 1);
        await recorder.star(FILE, '', undefined);
        control('cut', 2);
        expect(
            (await written()).map(({ parent, starred }) => [parent, starred]),
        ).toEqual([
            [null, false],
            [0, true],
            [1, false],
        ]);
    });
});
