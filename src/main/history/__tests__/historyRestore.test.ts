import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    playedRunsWithEngine,
    sliderText,
} from '../../__tests__/playedRunsFixture';
import { localHistory } from '../historyAccess';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines, type UpdateRecord } from '../historyRecords';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';
import { historiesOf } from './historiesFixture';

const FIRST = 'bass: $saw("c2")';
const PLAYED = `${sliderText('cut', 1)}\nbass: $saw("c3")`;
const TWEAKED = `${sliderText('cut', 2)}\nbass: $saw("c3")`;

let root: string;
let file: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-restore-'));
    file = path.join(root, 'song.sl');
    fs.writeFileSync(file, FIRST);
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

function setup() {
    const {
        land: landRun,
        moveSlider,
        playedRuns,
        record,
        clear,
    } = playedRunsWithEngine();
    const recorder = new HistoryRecorder({
        playedRuns,
        transport: () => ({ bar: 1, bpm: 120 }),
    });
    const changed = vi.fn();
    const store = new HistoryStore(root, { onChanged: changed });
    recorder.setStore(historiesOf(store));
    const access = localHistory(recorder);
    let nextId = 0;
    const submit = (source: string) => {
        nextId += 1;
        recorder.noteSubmitted(nextId, { filePath: file, sourceId: 'song' });
        record('song', source, nextId);
        return nextId;
    };
    const land = async (id: number) => {
        landRun(id);
        playedRuns.check();
        await recorder.flush();
    };
    /** Moves the slider of `PLAYED`, which at 2 plays `TWEAKED`. */
    const tweak = (value = 2) =>
        recorder.controlEdit({ key: 'cut' }, () => moveSlider('cut', value));
    const updates = async (): Promise<UpdateRecord[]> => {
        await recorder.flush();
        const { historyId } = (await store.open(file))!;
        return parseLines(
            fs.readFileSync(
                historyFilePath(path.join(root, '.shoreline'), historyId),
                'utf8',
            ),
        ).filter((r): r is UpdateRecord => r.t === 'u');
    };
    const idOf = async (src: string) =>
        (await updates()).find((u) => u.src === src)!.id;
    return {
        access,
        changed,
        clear,
        idOf,
        land,
        submit,
        tweak,
        updates,
    };
}

/** Plays `FIRST`, then `PLAYED`. */
const start = async (
    land: (id: number) => Promise<void>,
    submit: (source: string) => number,
) => {
    await land(submit(FIRST));
    await land(submit(PLAYED));
};

const parentOf = (all: UpdateRecord[], src: string) =>
    all.find((u) => u.src === src)!.prev;

describe('restoring an update while another plays', () => {
    it('keeps what plays the parent of its control edits until a later run lands', async () => {
        const { access, idOf, land, submit, tweak, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        const playing = await idOf(PLAYED);

        await access.restore(file, first);
        tweak();
        await land(submit('bass: $saw("e2")'));

        const all = await updates();
        expect(parentOf(all, TWEAKED)).toBe(playing);
        expect(parentOf(all, 'bass: $saw("e2")')).toBe(first);
    });

    it('follows what plays with a run submitted before the restore that lands after it', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        const playing = await idOf(PLAYED);

        const queued = submit('bass: $saw("d3")');
        await access.restore(file, first);
        await land(queued);
        await land(submit('bass: $saw("e2")'));

        const all = await updates();
        expect(parentOf(all, 'bass: $saw("d3")')).toBe(playing);
        expect(parentOf(all, 'bass: $saw("e2")')).toBe(first);
    });
});

describe('a control update still taking edits', () => {
    it('is listed, sounding and held', async () => {
        const { access, idOf, land, submit, tweak, updates } = setup();
        await start(land, submit);
        tweak();

        const view = (await access.view(file))!;
        expect(view.rows.map((r) => r.id)).toContain(view.sounding);
        expect(await access.source(file, view.sounding!)).toBe(TWEAKED);
        expect(await access.holds(file, TWEAKED)).toBe(true);

        await access.restore(file, await idOf(FIRST));
        expect((await updates()).map((u) => u.id)).toContain(view.sounding);
    });
});

describe('the text of an update a preview showed', () => {
    it('is what a restore brings back, however its control moves since', async () => {
        const { access, land, submit, tweak, updates } = setup();
        await start(land, submit);
        tweak();
        const { sounding } = (await access.view(file))!;
        const shown = await access.source(file, sounding!);
        tweak(3);
        tweak(1);
        expect(await access.restore(file, sounding!)).toBe(shown);
        expect((await updates()).map((u) => u.src)).toEqual([
            FIRST,
            PLAYED,
            TWEAKED,
            PLAYED,
        ]);
    });
});

describe('text a restore would replace', () => {
    it('is held once it played, and not when only the file has it', async () => {
        const { access, land, submit } = setup();
        expect(await access.holds(file, FIRST)).toBe(false);
        await start(land, submit);
        expect(await access.holds(file, FIRST)).toBe(true);
        expect(await access.holds(file, 'bass: $saw(')).toBe(false);
        fs.writeFileSync(file, 'bass: $saw("a1")');
        expect(await access.holds(file, 'bass: $saw("a1")')).toBe(false);
    });
});

describe('a star after a restore', () => {
    it('goes to the restored update until something newer plays', async () => {
        const { access, idOf, land, submit } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        const starred = async () =>
            (await access.view(file))!.rows
                .filter((r) => r.starred)
                .map((r) => r.id);

        await access.restore(file, first);
        expect(await access.star(file, FIRST)).toEqual({
            star: 'set',
            unplayed: false,
        });
        expect(await starred()).toEqual([first]);

        const next = 'bass: $saw("e2")';
        await land(submit(next));
        await access.star(file, next);
        expect(await starred()).toEqual([first, await idOf(next)]);
    });
});

describe('a run waiting for its bar', () => {
    const WAITED = 'bass: $saw("d3")';
    const NEXT = 'bass: $saw("e2")';

    it('follows the update restored before it, whatever is restored since', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        const playing = await idOf(PLAYED);
        await access.restore(file, first);
        const waiting = submit(WAITED);
        await access.restore(file, playing);
        await land(waiting);
        await land(submit(NEXT));
        const all = await updates();
        expect(parentOf(all, WAITED)).toBe(first);
        expect(parentOf(all, NEXT)).toBe(playing);
    });

    it('follows it still once the restore is undone, and the next run follows that run', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        await access.restore(file, first);
        const waiting = submit(WAITED);
        await access.undoRestore(file, first);
        await land(waiting);
        await land(submit(NEXT));
        const all = await updates();
        expect(parentOf(all, WAITED)).toBe(first);
        expect(parentOf(all, NEXT)).toBe(await idOf(WAITED));
    });

    it('is followed by the next run once a later restore is undone', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const playing = await idOf(PLAYED);
        await access.restore(file, await idOf(FIRST));
        const waiting = submit(WAITED);
        await access.restore(file, playing);
        await land(waiting);
        await access.undoRestore(file, playing);
        await land(submit(NEXT));
        expect(parentOf(await updates(), NEXT)).toBe(await idOf(WAITED));
    });

    it('stars a restored update that plays again, though its star was removed before', async () => {
        const { access, idOf, land, submit } = setup();
        await start(land, submit);
        const node = await idOf(FIRST);
        await access.tag(file, { kind: 'star', node, op: 'set' });
        await access.tag(file, { kind: 'star', node, op: 'del' });
        await access.restore(file, node);
        const waiting = submit(FIRST);
        expect(await access.star(file, FIRST)).toMatchObject({
            star: 'waiting',
        });
        await land(waiting);
        const starred = (await access.view(file))!.rows.filter(
            (r) => r.starred,
        );
        expect(starred.map((r) => r.id)).toEqual([node]);
    });
});

describe('undoing a restore', () => {
    it('puts the next run back where it was', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        const playing = await idOf(PLAYED);

        await access.restore(file, first);
        await access.undoRestore(file, first);
        const next = 'bass: $saw("e2")';
        await land(submit(next));
        expect(parentOf(await updates(), next)).toBe(playing);
    });

    it('goes back to an earlier restore that still stands', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        const playing = await idOf(PLAYED);
        await access.restore(file, first);
        await access.restore(file, playing);
        await access.undoRestore(file, playing);
        const next = 'bass: $saw("e2")';
        await land(submit(next));
        expect(parentOf(await updates(), next)).toBe(first);
    });

    it('leaves a run made since where it is', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await start(land, submit);
        const first = await idOf(FIRST);
        await access.restore(file, first);
        await land(submit('bass: $saw("e2")'));
        await access.undoRestore(file, first);
        await land(submit('bass: $saw("f2")'));
        const all = await updates();
        expect(parentOf(all, 'bass: $saw("e2")')).toBe(first);
        expect(parentOf(all, 'bass: $saw("f2")')).toBe(
            await idOf('bass: $saw("e2")'),
        );
    });
});

describe('what is playing', () => {
    it('is announced when a restored update plays again and when the engine stops', async () => {
        const { access, changed, clear, idOf, land, submit } = setup();
        await start(land, submit);
        await land(submit('bass: $saw("e2")'));
        const playing = await idOf(PLAYED);
        await access.restore(file, playing);

        changed.mockClear();
        await land(submit(PLAYED));
        expect((await access.view(file))!.sounding).toBe(playing);
        expect((await access.view(file))!.rows).toHaveLength(3);
        expect(changed).toHaveBeenCalledWith(file);

        changed.mockClear();
        clear();
        expect((await access.view(file))!.sounding).toBeNull();
        expect(changed).toHaveBeenCalledWith(file);
    });
});
