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

const ROOT_TEXT = 'bass: $saw("c2")';
const PLAYED = `${sliderText('cut', 1)}\nbass: $saw("c3")`;
const TWEAKED = `${sliderText('cut', 2)}\nbass: $saw("c3")`;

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
    const {
        land: landRun,
        moveSlider,
        playedRuns,
        recordSource,
        clear,
    } = playedRunsWithEngine();
    const recorder = new HistoryRecorder({
        playedRuns,
        transport: () => ({ bar: 1, bpm: 120 }),
    });
    const changed = vi.fn();
    const store = new HistoryStore(root, { onChanged: changed });
    recorder.setStore(store);
    const access = localHistory(recorder);
    let nextId = 0;
    const submit = (source: string) => {
        nextId += 1;
        recorder.noteSubmitted(nextId, { filePath: file, sourceId: 'song' });
        recordSource('song', source, nextId);
        return nextId;
    };
    const land = async (id: number) => {
        landRun(id);
        playedRuns.played();
        await recorder.flush();
    };
    /** Moves the slider of `PLAYED` to 2, which then plays `TWEAKED`. */
    const tweak = () => recorder.controlEdit('cut', () => moveSlider('cut', 2));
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
    return {
        access,
        changed,
        clear,
        idOf,
        land,
        recorder,
        submit,
        tweak,
        updates,
    };
}

const parentOf = (all: UpdateRecord[], src: string) =>
    all.find((u) => u.src === src)!.prev;

describe('restoring a node while another plays', () => {
    it('keeps what plays the parent of its control edits until a later run lands', async () => {
        const { access, idOf, land, submit, tweak, updates } = setup();
        await land(submit(PLAYED));
        const rootId = await idOf(ROOT_TEXT);
        const playing = await idOf(PLAYED);

        await access.restore(file, rootId, ROOT_TEXT);
        expect((await access.view(file))!.head).toBe(rootId);
        tweak();
        await land(submit('bass: $saw("e2")'));

        const all = await updates();
        expect(parentOf(all, TWEAKED)).toBe(playing);
        expect(parentOf(all, 'bass: $saw("e2")')).toBe(rootId);
    });

    it('follows what plays with a run submitted before the restore that lands after it', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await land(submit(PLAYED));
        const rootId = await idOf(ROOT_TEXT);
        const playing = await idOf(PLAYED);

        const queued = submit('bass: $saw("d3")');
        await access.restore(file, rootId, ROOT_TEXT);
        await land(queued);
        await land(submit('bass: $saw("e2")'));

        const all = await updates();
        expect(parentOf(all, 'bass: $saw("d3")')).toBe(playing);
        expect(parentOf(all, 'bass: $saw("e2")')).toBe(rootId);
    });
});

describe('a control update still taking edits', () => {
    it('is listed and sounding, and its text is never stashed as unsaved', async () => {
        const { access, idOf, land, submit, tweak, updates } = setup();
        await land(submit(PLAYED));
        const rootId = await idOf(ROOT_TEXT);
        tweak();

        const view = (await access.view(file))!;
        expect(view.rows.map((r) => r.id)).toContain(view.sounding);
        expect(await access.source(file, view.sounding!)).toBe(TWEAKED);

        await access.restore(file, rootId, TWEAKED);
        await access.restore(file, rootId, 'bass: $saw("g1")');
        const saves = (await access.view(file))!.rows.filter(
            (r) => r.kind === 'save',
        );
        expect(saves).toHaveLength(1);
        expect(await access.source(file, saves[0].id)).toBe('bass: $saw("g1")');
        expect((await updates()).map((u) => u.id)).toContain(view.sounding);
    });
});

describe('the text a restore replaces', () => {
    const stashes = async (access: ReturnType<typeof setup>['access']) =>
        (await access.view(file))!.rows.filter((r) => r.stash);

    it('is kept when it reached the file without history hearing of it', async () => {
        const { access, idOf, land, submit } = setup();
        await land(submit(PLAYED));
        const pulled = 'bass: $saw("a1")';
        fs.writeFileSync(file, pulled);

        await access.restore(file, await idOf(ROOT_TEXT), pulled);
        const kept = await stashes(access);
        expect(kept).toHaveLength(1);
        expect(await access.source(file, kept[0].id)).toBe(pulled);
    });

    it('is not kept again when it is a moment of the history', async () => {
        const { access, idOf, land, submit } = setup();
        await land(submit(PLAYED));
        await land(submit('bass: $saw("e2")'));
        const rootId = await idOf(ROOT_TEXT);

        await access.restore(file, rootId, 'bass: $saw("e2")');
        await access.restore(file, await idOf(PLAYED), ROOT_TEXT);
        expect(await stashes(access)).toEqual([]);
    });
});

describe('undoing a restore', () => {
    const saveOf = async (
        { access }: ReturnType<typeof setup>,
        src: string,
    ) => {
        const { rows } = (await access.view(file))!;
        for (const row of rows.filter((r) => r.kind === 'save')) {
            if ((await access.source(file, row.id)) === src) {
                return row;
            }
        }
        throw new Error(`No save of ${src}`);
    };

    it('puts the next run and save back where they were', async () => {
        const history = setup();
        const { access, idOf, land, recorder, submit, updates } = history;
        recorder.noteSave(file, ROOT_TEXT);
        await land(submit(PLAYED));
        recorder.noteSave(file, PLAYED);
        await recorder.flush();
        const rootId = await idOf(ROOT_TEXT);
        const playing = await idOf(PLAYED);

        await access.restore(file, rootId, PLAYED);
        await access.undoRestore(file, rootId);
        const next = 'bass: $saw("e2")';
        await land(submit(next));
        recorder.noteSave(file, next);
        await recorder.flush();

        expect(parentOf(await updates(), next)).toBe(playing);
        expect((await saveOf(history, next)).prev).toBe(
            (await saveOf(history, PLAYED)).id,
        );
    });

    it('goes back to an earlier restore that still stands', async () => {
        const { access, idOf, land, submit } = setup();
        await land(submit(PLAYED));
        const rootId = await idOf(ROOT_TEXT);
        const playing = await idOf(PLAYED);
        await access.restore(file, rootId, PLAYED);
        await access.restore(file, playing, ROOT_TEXT);
        await access.undoRestore(file, playing);
        expect((await access.view(file))!.head).toBe(rootId);
        await access.undoRestore(file, rootId);
        expect((await access.view(file))!.head).toBe(playing);
    });

    it('leaves a run made since where it is', async () => {
        const { access, idOf, land, submit, updates } = setup();
        await land(submit(PLAYED));
        const rootId = await idOf(ROOT_TEXT);
        await access.restore(file, rootId, PLAYED);
        await land(submit('bass: $saw("e2")'));
        await access.undoRestore(file, rootId);
        await land(submit('bass: $saw("f2")'));
        const all = await updates();
        expect(parentOf(all, 'bass: $saw("e2")')).toBe(rootId);
        expect(parentOf(all, 'bass: $saw("f2")')).toBe(
            await idOf('bass: $saw("e2")'),
        );
    });
});

describe('what is playing', () => {
    it('marks a save made before its text played', async () => {
        const { access, land, recorder, submit } = setup();
        recorder.noteSave(file, PLAYED);
        await land(submit(PLAYED));
        const saves = (await access.view(file))!.rows.filter(
            (r) => r.kind === 'save',
        );
        expect(saves.map((r) => r.playing)).toEqual([true]);
    });

    it('is announced when a restored moment plays again and when the engine stops', async () => {
        const { access, changed, clear, idOf, land, submit } = setup();
        await land(submit(PLAYED));
        await land(submit('bass: $saw("e2")'));
        const playing = await idOf(PLAYED);
        await access.restore(file, playing, PLAYED);

        changed.mockClear();
        await land(submit(PLAYED));
        expect((await access.view(file))!.sounding).toBe(playing);
        expect(changed).toHaveBeenCalledWith(file);

        changed.mockClear();
        clear();
        expect((await access.view(file))!.sounding).toBeNull();
        expect(changed).toHaveBeenCalledWith(file);
    });
});
