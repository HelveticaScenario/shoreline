import type { BindableTextModel } from './yjsModelOps';

export interface YjsModelBindingHost {
    /** Monaco `EndOfLineSequence.LF` numeric value (always `0`). */
    readonly eolLf: number;
    /**
     * When true, every open buffer maintains a live `Y.Doc` + `Y.UndoManager`
     * even while solo (`!isConnected()`), seamlessly attaching to the network
     * session on `attachSession()` without discarding solo undo history.
     */
    readonly alwaysOn?: boolean;
    /** In `alwaysOn` mode, returns whether `docKey` belongs to the active session workspace. */
    isSessionDoc?: (docKey: string) => boolean;
    isConnected: () => boolean;
    getModel: (relPath: string) => BindableTextModel | null;
    isActiveModel: (model: BindableTextModel) => boolean;
    getDocState: (relPath: string) => Promise<Uint8Array | null>;
    openFile: (
        relPath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    closeFile: (relPath: string) => void;
    sendUpdate: (relPath: string, update: Uint8Array) => void;
    onRemoteContent: (relPath: string, content: string) => void;
    /** Called when an uncommitted code preview updates the model (falls back to `onRemoteContent`). */
    onPreviewContent?: (relPath: string, content: string) => void;
    onModelSynced: (content: string) => void;
    /** Called after `entry.doc` mutates (local edit, remote delta, or initial hydration). */
    onDocChanged?: (relPath: string, hydratedNow?: boolean) => void;
    /** Called whenever `applyingRemote` transitions so model listeners can ignore remote edits. */
    onApplyingRemoteChange?: (applying: boolean) => void;
}
