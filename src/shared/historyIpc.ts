import type { HistoryView, TagEdit } from './historyTypes';

/** The channels that read, tag and restore patch histories. */
export const HISTORY_CHANNELS = {
    HISTORY_GET: 'modular:history:get',
    HISTORY_SOURCE: 'modular:history:source',
    HISTORY_TAG: 'modular:history:tag',
    HISTORY_RESTORE: 'modular:history:restore',
    HISTORY_UNDO_RESTORE: 'modular:history:undo-restore',
    HISTORY_ON_CHANGE: 'modular:history:on-change',
} as const;

/** Every `filePath` is the patch file's absolute path. */
export interface HistoryIPCHandlers {
    /** The file's history, or null when it has none. */
    [HISTORY_CHANNELS.HISTORY_GET]: (
        filePath: string,
    ) => Promise<HistoryView | null>;
    /** The text of node `id`, or null when the history has no such node. */
    [HISTORY_CHANNELS.HISTORY_SOURCE]: (
        filePath: string,
        id: string,
    ) => Promise<string | null>;
    [HISTORY_CHANNELS.HISTORY_TAG]: (
        filePath: string,
        edit: TagEdit,
    ) => Promise<void>;
    /**
     * Makes node `id` what the next run and save follow, first keeping
     * `bufferText`, the buffer's text, as a save marked as unsaved edits
     * unless the history already holds it; resolves to the node's text, or
     * null when the history has no such node.
     */
    [HISTORY_CHANNELS.HISTORY_RESTORE]: (
        filePath: string,
        id: string,
        bufferText: string,
    ) => Promise<string | null>;
    /**
     * Takes back a restore of node `id` whose buffer edit was undone, so the
     * next run and save follow what they did before it.
     */
    [HISTORY_CHANNELS.HISTORY_UNDO_RESTORE]: (
        filePath: string,
        id: string,
    ) => Promise<void>;
    /** Sent when the file's history gains records or what plays of it changes, on a session guest the host's. */
    [HISTORY_CHANNELS.HISTORY_ON_CHANGE]: (filePath: string) => void;
}
