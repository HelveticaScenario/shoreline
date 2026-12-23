import type {
    HistoryView,
    StarResult,
    TagEdit,
} from '../../shared/historyTypes';
import type { HistoryRecorder } from './historyRecorder';
import { newId } from './historyRecords';
import { historyViewOf, tagRecordsOf } from './historyView';

/**
 * Reading and marking a patch's history. `file` is the patch file's path, or
 * an untitled buffer's id; `by` the name of the session player who marks it.
 */
export interface HistoryMarker {
    view(file: string): Promise<HistoryView | null>;
    /** The text of update `id`, or null when there is none. */
    source(file: string, id: string): Promise<string | null>;
    tag(file: string, edit: TagEdit, by?: string): Promise<void>;
    /** Stars what the patch plays; its buffer holds `bufferText`. */
    star(file: string, bufferText: string, by?: string): Promise<StarResult>;
}

/** Reading, marking and restoring the histories this app records. */
export interface HistoryAccess extends HistoryMarker {
    /** Whether an update played exactly `text`. */
    holds(file: string, text: string): Promise<boolean>;
    /**
     * Makes update `id` what the next run follows. Resolves to its text, or
     * null when there is none.
     */
    restore(file: string, id: string): Promise<string | null>;
    /**
     * Takes back a restore of update `id` whose buffer edit was undone, so
     * the next run follows what it did before it.
     */
    undoRestore(file: string, id: string): Promise<void>;
}

/** The histories `recorder` records into, each call in order with recording. */
export function localHistory(
    recorder: Pick<
        HistoryRecorder,
        'read' | 'recorded' | 'restore' | 'star' | 'undoRestore' | 'withStore'
    >,
): HistoryAccess {
    // Tags fold last-writer-wins by time, so two edits in one millisecond
    // still take effect in the order they were made.
    let lastTagTs = 0;
    return {
        holds: async (file, text) => {
            const updates = (await recorder.read(file))?.fold.updates;
            return [...(updates?.values() ?? [])].some(
                ({ src }) => src === text,
            );
        },
        restore: (file, id) =>
            recorder.withStore(async (store) => {
                const recorded = await recorder.recorded(store, file);
                const update = recorded?.fold.updates.get(id);
                if (!recorded || !update) {
                    return null;
                }
                recorder.restore(recorded.history, update);
                return update.src;
            }, true),
        source: async (file, id) =>
            (await recorder.read(file))?.fold.updates.get(id)?.src ?? null,
        star: (file, bufferText, by) => recorder.star(file, bufferText, by),
        tag: async (file, edit, by) => {
            const ts = (lastTagTs = Math.max(Date.now(), lastTagTs + 1));
            await recorder.withStore(async (store) => {
                const opened = await store.read(file);
                if (!opened?.fold.updates.has(edit.node)) {
                    throw new Error('No such history update');
                }
                for (const record of tagRecordsOf(edit, ts, newId, by)) {
                    store.append(opened.history, record);
                }
                await store.flush();
            }, true);
        },
        undoRestore: async (file, id) => {
            await recorder.withStore(async (store) => {
                const opened = await store.read(file);
                if (opened) {
                    recorder.undoRestore(opened.history, id);
                }
            });
        },
        view: async (file) => {
            const recorded = await recorder.read(file);
            return (
                recorded &&
                historyViewOf(recorded.fold, recorded.sounding?.id ?? null)
            );
        },
    };
}
