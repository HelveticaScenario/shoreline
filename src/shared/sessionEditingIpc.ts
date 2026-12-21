/** The session channels for shared and untitled editors, control locks, and asset sync. */
export const SESSION_EDITING_CHANNELS = {
    SESSION_OPEN_SHARED_EDITOR: 'modular:session:open-shared-editor',
    SESSION_CREATE_UNTITLED: 'modular:session:create-untitled',
    SESSION_CLOSE_SHARED_EDITOR: 'modular:session:close-shared-editor',
    SESSION_PROMOTE_UNTITLED: 'modular:session:promote-untitled',
    SESSION_SET_CONTROL_LOCK: 'modular:session:set-control-lock',
    SESSION_CANCEL_ASSET_SYNC: 'modular:session:cancel-asset-sync',
} as const;

export interface SessionEditingIPCHandlers {
    [SESSION_EDITING_CHANNELS.SESSION_OPEN_SHARED_EDITOR]: (
        relativePath: string,
    ) => Promise<void>;
    [SESSION_EDITING_CHANNELS.SESSION_CREATE_UNTITLED]: (
        content: string,
    ) => Promise<{ path: string }>;
    [SESSION_EDITING_CHANNELS.SESSION_CLOSE_SHARED_EDITOR]: (
        relativePath: string,
    ) => Promise<void>;
    [SESSION_EDITING_CHANNELS.SESSION_PROMOTE_UNTITLED]: (
        untitledPath: string,
        filePath: string,
        content: string,
    ) => Promise<{ path: string; savedContent: string }>;
    [SESSION_EDITING_CHANNELS.SESSION_SET_CONTROL_LOCK]: (
        bufferPath: string,
        controlId: string,
        locked: boolean,
    ) => void;
    [SESSION_EDITING_CHANNELS.SESSION_CANCEL_ASSET_SYNC]: () => Promise<boolean>;
}
