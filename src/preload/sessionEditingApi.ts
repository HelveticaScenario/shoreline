import type { IPC_CHANNELS, IPCRequest, IPCResponse } from '../shared/ipcTypes';
import type { SlotClaimResult } from '../shared/sessionTypes';

type InvokeIPC = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
) => IPCResponse<(typeof IPC_CHANNELS)[T]>;

/** The session's shared and untitled editors, control locks, slot claims, and asset sync. */
export interface SessionEditingAPI {
    openSharedEditor: (relativePath: string) => Promise<void>;
    createUntitled: (content: string) => Promise<{ path: string }>;
    closeSharedEditor: (relativePath: string) => Promise<void>;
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
    claimSlot: (
        bufferPath: string,
        slotId: string,
        mode?: 'auto' | 'explicit',
        takeover?: boolean,
    ) => Promise<SlotClaimResult>;
    releaseSlot: (bufferPath: string, slotId: string) => Promise<boolean>;
}

export function sessionEditingApi(invokeIPC: InvokeIPC): SessionEditingAPI {
    return {
        openSharedEditor: (relativePath) =>
            invokeIPC('SESSION_OPEN_SHARED_EDITOR', relativePath),
        createUntitled: (content) =>
            invokeIPC('SESSION_CREATE_UNTITLED', content),
        closeSharedEditor: (relativePath) =>
            invokeIPC('SESSION_CLOSE_SHARED_EDITOR', relativePath),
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
        claimSlot: (bufferPath, slotId, mode, takeover) =>
            invokeIPC('SESSION_CLAIM_SLOT', bufferPath, slotId, mode, takeover),
        releaseSlot: (bufferPath, slotId) =>
            invokeIPC('SESSION_RELEASE_SLOT', bufferPath, slotId),
    };
}
