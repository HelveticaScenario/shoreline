import type { HistoryView, StarResult, TagEdit } from './historyTypes';

/** The channels that read, mark and restore patch histories. */
export const HISTORY_CHANNELS = {
    HISTORY_GET: 'modular:history:get',
    HISTORY_SOURCE: 'modular:history:source',
    HISTORY_TAG: 'modular:history:tag',
    HISTORY_STAR: 'modular:history:star',
    HISTORY_HOLDS: 'modular:history:holds',
    HISTORY_RESTORE: 'modular:history:restore',
    HISTORY_UNDO_RESTORE: 'modular:history:undo-restore',
    HISTORY_UNTITLED_CLOSED: 'modular:history:untitled-closed',
    HISTORY_BUFFERS_REOPENED: 'modular:history:buffers-reopened',
    HISTORY_ON_CHANGE: 'modular:history:on-change',
} as const;

/** An unsaved buffer that came back when the window opened. */
export interface ReopenedBuffer {
    /** The patch file's absolute path, or the untitled buffer's id. */
    patch: string;
    text: string;
}

/** Every `filePath` is the patch file's absolute path, or an untitled buffer's id. */
export interface HistoryIPCHandlers {
    /** The patch's history, or null when it has none. */
    [HISTORY_CHANNELS.HISTORY_GET]: (
        filePath: string,
    ) => Promise<HistoryView | null>;
    /** The text of update `id`, or null when the history has no such update. */
    [HISTORY_CHANNELS.HISTORY_SOURCE]: (
        filePath: string,
        id: string,
    ) => Promise<string | null>;
    [HISTORY_CHANNELS.HISTORY_TAG]: (
        filePath: string,
        edit: TagEdit,
    ) => Promise<void>;
    /** Stars what the patch plays; its buffer holds `bufferText`. */
    [HISTORY_CHANNELS.HISTORY_STAR]: (
        filePath: string,
        bufferText: string,
    ) => Promise<StarResult>;
    /** Whether an update of the history played exactly `text`. */
    [HISTORY_CHANNELS.HISTORY_HOLDS]: (
        filePath: string,
        text: string,
    ) => Promise<boolean>;
    /**
     * Makes update `id` what the next run follows; resolves to its text, or
     * null when the history has no such update.
     */
    [HISTORY_CHANNELS.HISTORY_RESTORE]: (
        filePath: string,
        id: string,
    ) => Promise<string | null>;
    /**
     * Takes back a restore of update `id` whose buffer edit was undone, so
     * the next run follows what it did before it.
     */
    [HISTORY_CHANNELS.HISTORY_UNDO_RESTORE]: (
        filePath: string,
        id: string,
    ) => Promise<void>;
    /**
     * Untitled buffer `id` closed unsaved, and its history goes with it. A
     * session guest's own buffers are only set aside, and keep theirs.
     */
    [HISTORY_CHANNELS.HISTORY_UNTITLED_CLOSED]: (id: string) => void;
    /**
     * The window opened with `buffers` unsaved from the last time. Their next
     * runs go on from what their text came from. The histories of untitled
     * buffers that neither the window nor a session brings back go.
     */
    [HISTORY_CHANNELS.HISTORY_BUFFERS_REOPENED]: (
        buffers: ReopenedBuffer[],
    ) => void;
    /** Sent when the patch's history gains records or what plays of it changes, on a session guest the host's. */
    [HISTORY_CHANNELS.HISTORY_ON_CHANGE]: (filePath: string) => void;
}
