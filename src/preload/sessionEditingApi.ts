import type { IPC_CHANNELS, IPCRequest, IPCResponse } from '../shared/ipcTypes';
import type {
    InitialHostBuffer,
    SessionCancelRunResult,
} from '../shared/sessionTypes';

type InvokeIPC = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
) => IPCResponse<(typeof IPC_CHANNELS)[T]>;

/** The session's shared and untitled editors, control locks, and cancelling. */
export interface SessionEditingAPI {
    openSharedEditor: (relativePath: string) => Promise<void>;
    createUntitled: (content: string) => Promise<{ path: string }>;
    /**
     * On the host: closes a tab for everyone. Resolves to whether it did, which
     * it does not with unsaved edits unless `discard`.
     */
    closeSharedEditor: (
        relativePath: string,
        discard: boolean,
    ) => Promise<boolean>;
    /** On a guest: resolves to whether the host's user has to decide. */
    requestEditorClose: (relativePath: string) => Promise<boolean>;
    declineClose: (relativePath: string) => Promise<void>;
    shareBuffer: (buffer: InitialHostBuffer) => Promise<void>;
    promoteUntitled: (
        untitledPath: string,
        filePath: string,
        content: string,
    ) => Promise<{ path: string; savedContent: string }>;
    setControlLock: (
        bufferPath: string,
        controlId: string,
        locked: boolean,
    ) => Promise<void>;
    cancelAssetSync: () => Promise<boolean>;
    cancelQueuedRun: () => Promise<SessionCancelRunResult>;
}

export function sessionEditingApi(invokeIPC: InvokeIPC): SessionEditingAPI {
    return {
        openSharedEditor: (relativePath) =>
            invokeIPC('SESSION_OPEN_SHARED_EDITOR', relativePath),
        createUntitled: (content) =>
            invokeIPC('SESSION_CREATE_UNTITLED', content),
        closeSharedEditor: (relativePath, discard) =>
            invokeIPC('SESSION_CLOSE_SHARED_EDITOR', relativePath, discard),
        requestEditorClose: (relativePath) =>
            invokeIPC('SESSION_REQUEST_EDITOR_CLOSE', relativePath),
        declineClose: (relativePath) =>
            invokeIPC('SESSION_DECLINE_CLOSE', relativePath),
        shareBuffer: (buffer) => invokeIPC('SESSION_SHARE_BUFFER', buffer),
        promoteUntitled: (untitledPath, filePath, content) =>
            invokeIPC(
                'SESSION_PROMOTE_UNTITLED',
                untitledPath,
                filePath,
                content,
            ),
        setControlLock: (bufferPath, controlId, locked) =>
            invokeIPC(
                'SESSION_SET_CONTROL_LOCK',
                bufferPath,
                controlId,
                locked,
            ),
        cancelAssetSync: () => invokeIPC('SESSION_CANCEL_ASSET_SYNC'),
        cancelQueuedRun: () => invokeIPC('SESSION_CANCEL_QUEUED_RUN'),
    };
}
