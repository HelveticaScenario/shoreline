import type { HistoryView, TagEdit } from '../../shared/historyTypes';
import type { HistoryRecorder } from './historyRecorder';
import { newId } from './historyRecords';
import {
    historyViewOf,
    restoredHeads,
    sourceOf,
    tagRecordsOf,
} from './historyView';

/** Reading a patch file's history, by the file's path. */
export interface HistoryReader {
    view(filePath: string): Promise<HistoryView | null>;
    source(filePath: string, id: string): Promise<string | null>;
}

/** Reading, tagging and restoring the histories this app records. */
export interface HistoryAccess extends HistoryReader {
    tag(filePath: string, edit: TagEdit): Promise<void>;
    /**
     * Makes node `id` what the next run and save follow, first keeping
     * `bufferText`, the buffer's text, as a save marked as unsaved edits
     * unless the history already holds it. Resolves to the node's text once
     * written, or null when there is no such node.
     */
    restore(
        filePath: string,
        id: string,
        bufferText: string,
    ): Promise<string | null>;
}

/** The histories `recorder` records into, each call in order with recording. */
export function localHistory(
    recorder: Pick<
        HistoryRecorder,
        'branchFrom' | 'read' | 'recorded' | 'withStore'
    >,
): HistoryAccess {
    // Tags fold last-writer-wins by time, so two edits in one millisecond
    // still take effect in the order they were made.
    let lastTagTs = 0;
    return {
        restore: async (filePath, id, bufferText) => {
            const ts = Date.now();
            const text = await recorder.withStore(async (store) => {
                const opened = await recorder.recorded(store, filePath);
                const heads = opened && restoredHeads(opened.fold, id);
                if (!opened || !heads) {
                    return null;
                }
                const { fold, history } = opened;
                const held = [
                    ...fold.updates.values(),
                    ...fold.saves.values(),
                ].some(({ src }) => src === bufferText);
                if (!held) {
                    store.append(history, {
                        id: newId(),
                        prev: history.saveHead,
                        src: bufferText,
                        stash: true,
                        t: 's',
                        ts,
                    });
                }
                if (heads.update) {
                    const { id: head, src } = heads.update;
                    recorder.branchFrom(history, { id: head, src });
                }
                if (heads.save) {
                    history.saveHead = heads.save.id;
                }
                await store.flush();
                return sourceOf(fold, id);
            }, true);
            return text ?? null;
        },
        source: async (filePath, id) => {
            const opened = await recorder.read(filePath);
            return opened ? sourceOf(opened.fold, id) : null;
        },
        tag: async (filePath, edit) => {
            const ts = (lastTagTs = Math.max(Date.now(), lastTagTs + 1));
            await recorder.withStore(async (store) => {
                const opened = await store.read(filePath);
                const node = 'node' in edit ? edit.node : null;
                if (
                    !opened ||
                    (node !== null && sourceOf(opened.fold, node) === null)
                ) {
                    throw new Error('No such history node');
                }
                for (const record of tagRecordsOf(edit, ts, newId)) {
                    store.append(opened.history, record);
                }
                await store.flush();
            }, true);
        },
        view: async (filePath) => {
            const opened = await recorder.read(filePath);
            return opened
                ? historyViewOf(opened.fold, {
                      head: opened.head,
                      saveHead: opened.history.saveHead,
                      sounding: opened.sounding?.id ?? null,
                  })
                : null;
        },
    };
}
