import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { stampPatchVersionSource } from '../../../shared/patchVersionStamp';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { localHistory } from '../historyAccess';
import { HistoryRecorder } from '../historyRecorder';
import { HistoryStore } from '../historyStore';
import { PatchHistories } from '../patchHistories';

const untitledDirOf = (root: string) => path.join(root, '.untitled');

/** The untitled buffers' histories, in a folder inside the workspace `root`. */
export function untitledStoreIn(root: string): HistoryStore {
    const dir = untitledDirOf(root);
    fs.mkdirSync(dir, { recursive: true });
    return new HistoryStore(dir);
}

/** The histories of the files `files` keeps, and of untitled buffers in a folder inside its own. */
export function historiesOf(files: HistoryStore): PatchHistories {
    return new PatchHistories(untitledStoreIn(files.root), files);
}

/** The history files in the workspace `root`, and in the untitled buffers' folder inside it. */
export const historyFilesIn = (root: string) => {
    const namesIn = (dir: string) => {
        const history = path.join(dir, '.shoreline', 'history');
        return fs.existsSync(history) ? fs.readdirSync(history) : [];
    };
    return { files: namesIn(root), untitled: namesIn(untitledDirOf(root)) };
};

/** One run of the app, whose histories are `histories`, those of workspace folder `root` unless given. */
export function startApp(
    root: string,
    histories = historiesOf(new HistoryStore(root)),
) {
    const { land, moveSlider, playedRuns, record } = playedRunsWithEngine();
    const recorder = new HistoryRecorder({
        playedRuns,
        transport: () => ({ bar: 1, bpm: 120 }),
    });
    recorder.setStore(histories);
    const access = localHistory(recorder);
    let updateId = 0;
    /** Submits a run of `source` from the buffer of `file`, or an untitled one; the function it returns lands it. */
    const submit = (file: string, source: string) => {
        updateId += 1;
        const id = updateId;
        recorder.noteSubmitted(id, {
            filePath: path.isAbsolute(file) ? file : undefined,
            sourceId: file,
        });
        record(file, source, id);
        return () => {
            land(id);
            playedRuns.check();
        };
    };
    return {
        access,
        histories,
        move: (from: string, to: string) => {
            fs.renameSync(from, to);
            recorder.notePathMoved(from, to);
        },
        moveSlider: (label: string, value: number) =>
            recorder.controlEdit({ by: undefined, key: label }, () =>
                moveSlider(label, value),
            ),
        play: (file: string, source: string) => submit(file, source)(),
        recorder,
        /** Saves `text` to `file` as the app does, `from` an untitled buffer or its own. */
        save: (file: string, text: string, from?: string) => {
            const id = histories.headerId(file, from !== undefined);
            fs.writeFileSync(file, stampPatchVersionSource(text, '1.0.0', id));
            if (from !== undefined) {
                recorder.noteUntitledSaved(from, file);
            }
        },
        submit,
        /** What the patch at `file` played, each as `text < text before it`, starred ones with a `*`. */
        tree: async (file: string): Promise<string[] | null> => {
            const { fold } = (await recorder.read(file)) ?? {};
            return (
                (fold &&
                    [...fold.updates.values()].map(({ id, prev, src }) => {
                        const before = prev && fold.updates.get(prev)?.src;
                        const star = fold.stars.has(id) ? '*' : '';
                        return `${src}${star} < ${before ?? '-'}`;
                    })) ??
                null
            );
        },
    };
}

/**
 * Makes opening files under `dir` fail with `code`, as a lock or a lost
 * permission does, until the function it returns is called.
 */
export function failOpens(dir: string, code: string): () => void {
    const open = fs.promises.open;
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation((async (
        ...args: Parameters<typeof open>
    ) => {
        if (String(args[0]).startsWith(dir + path.sep)) {
            throw Object.assign(new Error(code), { code });
        }
        return open(...args);
    }) as typeof open);
    return () => spy.mockRestore();
}
