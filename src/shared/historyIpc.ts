import type { HistoryView, TagEdit } from './historyTypes';

/** The channels that read, tag and restore patch histories. */
export const HISTORY_CHANNELS = {
    HISTORY_GET: 'modular:history:get',
    HISTORY_SOURCE: 'modular:history:source',
    HISTORY_TAG: 'modular:history:tag',
    HISTORY_RESTORE: 'modular:history:restore',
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
     * `bufferText`, the buffer's unsaved text when given, as a save marked as
     * unsaved edits unless it is what plays; resolves to the node's text, or
     * null when the history has no such node.
     */
    [HISTORY_CHANNELS.HISTORY_RESTORE]: (
        filePath: string,
        id: string,
        bufferText: string | null,
    ) => Promise<string | null>;
    /** Sent after new records of the file's history are written, on a session guest the host's. */
    [HISTORY_CHANNELS.HISTORY_ON_CHANGE]: (filePath: string) => void;
}
