import type { CodeStyle } from '@shoreline/lang';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { unformatPath } from '../components/monaco/monacoHelpers';
import { fromSessionBufferPath } from './sessionBridge';

export function modelUriToBufferId(
    uri: { fsPath?: string; path?: string } | null | undefined,
): string | null {
    const raw = uri?.fsPath ?? uri?.path;
    if (!raw) {
        return null;
    }
    const unformatted = unformatPath(raw);
    if (
        unformatted.startsWith('/untitled-') ||
        unformatted.startsWith('/untitled:')
    ) {
        return unformatted.slice(1);
    }
    return unformatted;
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
        edits: readonly SessionCodePreviewEdit[],
        owner?: string,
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

function bufferIdOf(pathOrBufferId: string): string {
    return fromSessionBufferPath(pathOrBufferId) ?? pathOrBufferId;
}

/** Reconcile a local Monaco model back to its authoritative `Y.Doc` text. */
export function resyncSessionModel(bufferPath: string): void {
    editorBinding?.resyncModel(bufferIdOf(bufferPath));
}

/**
 * Synchronously commit a local Monaco preview diff (from an active continuous
 * control drag) into the buffer's `Y.Doc` under `LOCAL_ORIGIN`, eliminating
 * any async desync window between Monaco and Yjs on pointer release and
 * creating one single atomic undo step on mouse-up.
 */
export function syncLocalPreviewToYjs(bufferPath: string): boolean {
    return (
        editorBinding?.syncLocalPreviewToYjs(bufferIdOf(bufferPath)) ?? false
    );
}

export interface SessionCodePreviewEdit {
    start: number;
    end: number;
    text: string;
}

/**
 * Apply live preview edits directly to a buffer's Monaco model without
 * mutating `Y.Doc` or `Y.UndoManager` (used during continuous control drags on
 * both the dragging peer and remote peers).
 */
export function applySessionCodePreview(
    pathOrBufferId: string,
    edits: readonly SessionCodePreviewEdit[],
    owner?: string,
): boolean {
    return (
        editorBinding?.applyCodePreviewEdits(
            bufferIdOf(pathOrBufferId),
            edits,
            owner,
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
