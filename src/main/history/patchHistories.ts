import path from 'node:path';
import type { ReopenedBuffer } from '../../shared/historyIpc';
import { PATCH_EXTENSION } from '../../shared/patchFiles';
import { toUntitledSessionPath } from '../../shared/sessionPaths';
import { readPatchFile } from './historyFiles';
import type { HistoryFold } from './historyFold';
import type { HistoryRecord } from './historyRecords';
import type { HistoryStore } from './historyStore';
import type { PatchHistory } from './openHistory';

/** The id of the untitled buffer whose history names `filePath`. */
export const untitledIdAt = (filePath: string): string =>
    path.basename(filePath, PATCH_EXTENSION);

/**
 * The histories of the patches open in the app, by a file's absolute path or
 * an untitled buffer's id. Those of files are in the workspace folder, and
 * there are none without one. Those of untitled buffers are in a folder of
 * the app's own until the buffer is saved. Each names a path there by its
 * buffer's id, where no file ever is.
 */
export class PatchHistories {
    constructor(
        private readonly untitled: HistoryStore,
        private readonly files: HistoryStore | null,
    ) {}

    async open(patch: string): Promise<PatchHistory | null> {
        const { filePath, store } = this.placeOf(patch);
        return (await store?.open(filePath)) ?? null;
    }

    async read(
        patch: string,
        extra?: (history: PatchHistory) => readonly HistoryRecord[],
    ): Promise<{ history: PatchHistory; fold: HistoryFold } | null> {
        const { filePath, store } = this.placeOf(patch);
        return (await store?.read(filePath, extra)) ?? null;
    }

    append(history: PatchHistory, record: HistoryRecord): void {
        this.storeOf(history)?.append(history, record);
    }

    changed(history: PatchHistory): void {
        this.storeOf(history)?.changed(history);
    }

    async flush(): Promise<void> {
        await Promise.all([this.untitled.flush(), this.files?.flush()]);
    }

    headerId(absPath: string, fresh: boolean): string | null {
        return this.files?.headerId(absPath, fresh) ?? null;
    }

    moved(fromAbs: string, toAbs: string): () => Promise<void> {
        return this.files?.moved(fromAbs, toAbs) ?? (async () => {});
    }

    /**
     * Notes at once that untitled buffer `id` was saved as the patch file at
     * `absPath`. The task it returns makes its history that file's, and runs
     * after what was to be recorded of the buffer.
     */
    savedAs(id: string, absPath: string): () => Promise<void> {
        // The file may move before the task runs.
        const headerId = readPatchFile(absPath)?.id ?? null;
        return async () => {
            const opened = await this.untitled.read(this.untitledPath(id));
            await this.untitled.flush();
            await this.files?.adopt(absPath, headerId, opened?.history);
            await this.files?.flush();
            await this.untitledClosed(id);
        };
    }

    /** Drops the history of untitled buffer `id`, whose id the next one may take. */
    untitledClosed(id: string): Promise<void> {
        const closed = this.untitledPath(id);
        return this.untitled.forget((filePath) => filePath === closed);
    }

    /**
     * Notes that `buffers` came back unsaved as the window opened: the next
     * run of each goes on from its text. The histories of other untitled
     * buffers go, as new ones may take their ids.
     */
    reopened(buffers: readonly ReopenedBuffer[]): Promise<void> {
        const reopened = new Set<string>();
        for (const { patch, text } of buffers) {
            const { filePath, store } = this.placeOf(patch);
            store?.startFrom(filePath, text);
            reopened.add(filePath);
        }
        return this.untitled.forget((filePath) => !reopened.has(filePath));
    }

    private untitledPath(id: string): string {
        return path.join(this.untitled.root, `${id}${PATCH_EXTENSION}`);
    }

    /** The store a patch's history is in, and the path it names there. */
    private placeOf(patch: string) {
        return toUntitledSessionPath(patch) === null
            ? { filePath: patch, store: this.files }
            : { filePath: this.untitledPath(patch), store: this.untitled };
    }

    private storeOf(history: PatchHistory) {
        return [this.untitled, this.files].find((s) => s?.holds(history));
    }
}
