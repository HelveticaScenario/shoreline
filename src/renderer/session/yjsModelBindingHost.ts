import type { EditKind } from '../../shared/sessionTypes';
import type { BindableTextModel } from './yjsModelOps';

export interface YjsModelBindingHost {
    /** Monaco `EndOfLineSequence.LF` numeric value (always `0`). */
    readonly eolLf: number;
    /** Whether `docKey` belongs to the active session's workspace. */
    isSessionDoc: (docKey: string) => boolean;
    isConnected: () => boolean;
    getModel: (relPath: string) => BindableTextModel | null;
    isActiveModel: (model: BindableTextModel) => boolean;
    getDocState: (relPath: string) => Promise<Uint8Array | null>;
    openFile: (
        relPath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    closeFile: (relPath: string) => void;
    /** Sends an edit, made the `kind` way, to the session. */
    sendUpdate: (relPath: string, update: Uint8Array, kind: EditKind) => void;
    /** Called when something other than typing in the editor sets the model's text. */
    onRemoteContent: (relPath: string, content: string) => void;
    onModelSynced: (content: string) => void;
    /** Called after `entry.doc` mutates (local edit, remote delta, or initial hydration). */
    onDocChanged: (relPath: string, hydratedNow?: boolean) => void;
    /** Called whenever `applyingRemote` transitions so model listeners can ignore remote edits. */
    onApplyingRemoteChange: (applying: boolean) => void;
}
