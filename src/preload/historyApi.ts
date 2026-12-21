import type {
    HISTORY_CHANNELS,
    HistoryIPCHandlers,
} from '../shared/historyIpc';
import type { IPC_CHANNELS, IPCRequest, IPCResponse } from '../shared/ipcTypes';

type InvokeIPC = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
) => IPCResponse<(typeof IPC_CHANNELS)[T]>;

type Handler<T extends keyof typeof HISTORY_CHANNELS> =
    HistoryIPCHandlers[(typeof HISTORY_CHANNELS)[T]];

/** Patch histories: reading, tagging and restoring nodes. */
export interface HistoryAPI {
    get: Handler<'HISTORY_GET'>;
    source: Handler<'HISTORY_SOURCE'>;
    tag: Handler<'HISTORY_TAG'>;
    restore: Handler<'HISTORY_RESTORE'>;
    undoRestore: Handler<'HISTORY_UNDO_RESTORE'>;
    /** Calls back with a patch file's path when its history gains records. */
    onChange: (callback: (filePath: string) => void) => () => void;
}

export function historyApi(
    invokeIPC: InvokeIPC,
    onChange: HistoryAPI['onChange'],
): HistoryAPI {
    return {
        get: (filePath) => invokeIPC('HISTORY_GET', filePath),
        onChange,
        restore: (filePath, id, bufferText) =>
            invokeIPC('HISTORY_RESTORE', filePath, id, bufferText),
        source: (filePath, id) => invokeIPC('HISTORY_SOURCE', filePath, id),
        tag: (filePath, edit) => invokeIPC('HISTORY_TAG', filePath, edit),
        undoRestore: (filePath, id) =>
            invokeIPC('HISTORY_UNDO_RESTORE', filePath, id),
    };
}
