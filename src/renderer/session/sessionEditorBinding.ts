import type { editor, IPosition } from 'monaco-editor';
import type { CodeStyle } from '@shoreline/lang';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import type {
    RemoteCursorState,
    SemanticControlIntent,
} from '../../shared/sessionTypes';
import { unformatPath } from '../components/monaco/monacoHelpers';
import { fromSessionBufferPath } from './sessionBridge';
import type { PreviewOptions } from './yjsPreviewOps';
import type { TextEdit } from './yjsPreviewRegions';

/** The slash `formatPath` puts before an untitled buffer or a Windows path. */
const ADDED_SLASH = /^\/(?=untitled[-:]|[a-zA-Z]:[\\/]|\\)/;

/**
 * The id of the buffer `formatPath` made `uri` from. It reads `path`, which
 * holds the id as written: `fsPath` lowercases a drive letter and, on Windows,
 * turns every slash.
 */
export function modelUriToBufferId(
    uri: { path?: string } | null | undefined,
): string | null {
    return uri?.path ? unformatPath(uri.path).replace(ADDED_SLASH, '') : null;
}

/**
 * The editor's Yjs binding, keyed by buffer id. Every function below takes a
 * session-relative path or a buffer id and resolves it here.
 */
export interface SessionEditorBinding {
    resyncModel(bufferId: string): void;
    syncLocalPreviewToYjs(bufferId: string): boolean;
    applyCodePreviewEdits(
        bufferId: string,
        edits: readonly TextEdit[],
        options?: PreviewOptions,
    ): boolean;
    getModelText(bufferId: string): string | null;
    encodeRelPos(bufferId: string, offset: number): number[] | undefined;
    resolveRelPos(
        bufferId: string,
        bytes: readonly number[] | undefined,
    ): number | null;
}

let editorBinding: SessionEditorBinding | null = null;

export function setSessionEditorBinding(
    binding: SessionEditorBinding | null,
): void {
    editorBinding = binding;
}

const docListeners = new Set<() => void>();

/** Hear of every change to a buffer's `Y.Doc`, and of its text first loading. */
export function subscribeSessionDocs(listener: () => void): () => void {
    docListeners.add(listener);
    return () => {
        docListeners.delete(listener);
    };
}

export function notifySessionDocChanged(): void {
    for (const listener of docListeners) {
        listener();
    }
}

function bufferIdOf(pathOrBufferId: string): string {
    return fromSessionBufferPath(pathOrBufferId) ?? pathOrBufferId;
}

/** Reconcile a local Monaco model back to its authoritative `Y.Doc` text. */
export function resyncSessionModel(bufferPath: string): void {
    editorBinding?.resyncModel(bufferIdOf(bufferPath));
}

/** Land this peer's control previews in the buffer's `Y.Doc` as one undo step. */
export function syncLocalPreviewToYjs(bufferPath: string): boolean {
    return (
        editorBinding?.syncLocalPreviewToYjs(bufferIdOf(bufferPath)) ?? false
    );
}

/**
 * Apply live preview edits directly to a buffer's Monaco model without
 * mutating `Y.Doc` or `Y.UndoManager` (used during continuous control drags on
 * both the dragging peer and remote peers).
 */
export function applySessionCodePreview(
    pathOrBufferId: string,
    edits: readonly TextEdit[],
    owner?: string,
): boolean {
    return (
        editorBinding?.applyCodePreviewEdits(
            bufferIdOf(pathOrBufferId),
            edits,
            { owner },
        ) ?? false
    );
}

/** Read a buffer's current Monaco model text (including any active live preview). */
export function getSessionModelText(pathOrBufferId: string): string | null {
    return editorBinding?.getModelText(bufferIdOf(pathOrBufferId)) ?? null;
}

/**
 * Preview `intent` on `bufferPath`'s model without touching its `Y.Doc`.
 * `resolvedAnchor` is the call offset in the model text for intents anchored
 * to a call (EQ, keyframes), and `owner` names a peer's control lock for a
 * remote preview. Returns true when the model shows the intent.
 */
export function previewSemanticIntent(
    bufferPath: string,
    intent: SemanticControlIntent,
    options: { resolvedAnchor?: number; style?: CodeStyle; owner?: string },
): boolean {
    const source = getSessionModelText(bufferPath);
    if (source === null) {
        return false;
    }
    const computed = computeSemanticControlCommit(source, intent, options);
    if (computed.result.applied && computed.edits) {
        return applySessionCodePreview(
            bufferPath,
            computed.edits,
            options.owner,
        );
    }
    return (
        computed.result.reason === 'no-change' &&
        applySessionCodePreview(bufferPath, [], options.owner)
    );
}

export function encodeSessionRelPos(
    bufferPath: string,
    offset: number,
): number[] | undefined {
    return editorBinding?.encodeRelPos(bufferIdOf(bufferPath), offset);
}

export function resolveSessionRelPos(
    bufferPath: string,
    bytes: readonly number[] | undefined,
): number | null {
    return editorBinding?.resolveRelPos(bufferIdOf(bufferPath), bytes) ?? null;
}

/** Where `cursor` is in `model`, its file's model. Null while the shared text
 *  has yet to load or to reach the cursor. */
export function cursorPosition(
    model: editor.ITextModel,
    cursor: RemoteCursorState,
): IPosition | null {
    if (!cursor.relPos) {
        return model.validatePosition(cursor);
    }
    const offset = resolveSessionRelPos(cursor.filePath, cursor.relPos);
    return offset === null ? null : model.getPositionAt(offset);
}
