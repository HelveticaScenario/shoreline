import type {
    HISTORY_CHANNELS,
    HistoryIPCHandlers,
} from '../shared/historyIpc';
import type {
    IPC_CHANNELS,
    IPCRequest,
    IPCResponse,
    Promisify,
} from '../shared/ipcTypes';

type InvokeIPC = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
) => IPCResponse<(typeof IPC_CHANNELS)[T]>;

type Handler<T extends keyof typeof HISTORY_CHANNELS> =
    HistoryIPCHandlers[(typeof HISTORY_CHANNELS)[T]];

/** Patch histories: reading, marking and restoring updates. */
export interface HistoryAPI {
    get: Handler<'HISTORY_GET'>;
    source: Handler<'HISTORY_SOURCE'>;
    tag: Handler<'HISTORY_TAG'>;
    star: Handler<'HISTORY_STAR'>;
    holds: Handler<'HISTORY_HOLDS'>;
    restore: Handler<'HISTORY_RESTORE'>;
    undoRestore: Handler<'HISTORY_UNDO_RESTORE'>;
    untitledClosed: Promisify<Handler<'HISTORY_UNTITLED_CLOSED'>>;
    buffersReopened: Promisify<Handler<'HISTORY_BUFFERS_REOPENED'>>;
    /** Calls back with a patch file's path when its history gains records. */
    onChange: (callback: (filePath: string) => void) => () => void;
}

export function historyApi(
    invokeIPC: InvokeIPC,
    onChange: HistoryAPI['onChange'],
): HistoryAPI {
    return {
        buffersReopened: (buffers) =>
            invokeIPC('HISTORY_BUFFERS_REOPENED', buffers),
        get: (filePath) => invokeIPC('HISTORY_GET', filePath),
        holds: (filePath, text) => invokeIPC('HISTORY_HOLDS', filePath, text),
        onChange,
        restore: (filePath, id) => invokeIPC('HISTORY_RESTORE', filePath, id),
        source: (filePath, id) => invokeIPC('HISTORY_SOURCE', filePath, id),
        star: (filePath, bufferText) =>
            invokeIPC('HISTORY_STAR', filePath, bufferText),
        tag: (filePath, edit) => invokeIPC('HISTORY_TAG', filePath, edit),
        undoRestore: (filePath, id) =>
            invokeIPC('HISTORY_UNDO_RESTORE', filePath, id),
        untitledClosed: (id) => invokeIPC('HISTORY_UNTITLED_CLOSED', id),
    };
}
