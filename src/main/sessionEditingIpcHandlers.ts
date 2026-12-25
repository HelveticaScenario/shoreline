import type { IPC_CHANNELS, IPCHandlers } from '../shared/ipcTypes';
import type { SessionManager } from './session/sessionManager';

type RegisterIPCHandler = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    handler: IPCHandlers[(typeof IPC_CHANNELS)[T]],
) => void;

/**
 * The session channels for shared and untitled editors, control locks, and
 * cancelling an update or an asset sync.
 */
export function registerSessionEditingHandlers(
    registerIPCHandler: RegisterIPCHandler,
    sessionManager: SessionManager,
): void {
    registerIPCHandler('SESSION_OPEN_SHARED_EDITOR', (relativePath) =>
        sessionManager.openSharedEditor(relativePath),
    );
    registerIPCHandler('SESSION_CREATE_UNTITLED', (content) =>
        sessionManager.createUntitledBuffer(content),
    );
    registerIPCHandler('SESSION_CLOSE_SHARED_EDITOR', (relativePath, discard) =>
        sessionManager.closeSharedEditor(relativePath, discard),
    );
    registerIPCHandler('SESSION_REQUEST_EDITOR_CLOSE', (relativePath) =>
        sessionManager.requestEditorClose(relativePath),
    );
    registerIPCHandler('SESSION_DECLINE_CLOSE', (relativePath) => {
        sessionManager.declineClose(relativePath);
    });
    registerIPCHandler('SESSION_SHARE_BUFFER', (buffer) =>
        sessionManager.shareBuffer(buffer),
    );
    registerIPCHandler('SESSION_CANCEL_QUEUED_RUN', () =>
        sessionManager.cancelQueuedRun(),
    );
    registerIPCHandler(
        'SESSION_PROMOTE_UNTITLED',
        (untitledPath, filePath, content) =>
            sessionManager.promoteUntitled(untitledPath, filePath, content),
    );
    registerIPCHandler(
        'SESSION_SET_CONTROL_LOCK',
        (bufferPath, controlId, locked) => {
            sessionManager.setControlLock(bufferPath, controlId, locked);
        },
    );
    registerIPCHandler('SESSION_CANCEL_ASSET_SYNC', () =>
        sessionManager.cancelAssetSync(),
    );
}
