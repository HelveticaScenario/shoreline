import type { CodeStyle } from '@shoreline/lang';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import type { ComputedControlCommit } from '../../shared/controlCommitValidation';
import { literalPlaces, literalTexts } from '../../shared/controlLiterals';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { writeFromControl } from '../app/controlWrites';
import { unformatPath } from '../components/monaco/monacoHelpers';
import { fromSessionBufferPath } from './sessionBridge';
import { ShownLiterals } from './shownLiterals';
import type { PreviewOptions } from './yjsPreviewOps';
import type { SourceEdit } from '@shoreline/lang';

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
    rename(oldBufferId: string, newBufferId: string): void;
    resyncModel(bufferId: string): void;
    syncLocalPreviewToYjs(bufferId: string): boolean;
    applyCodePreviewEdits(
        bufferId: string,
        edits: readonly SourceEdit[],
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

/** The literals of the controls each buffer previewed, as its model last read. */
const shownByBuffer = new Map<string, ShownLiterals>();

export function setSessionEditorBinding(
    binding: SessionEditorBinding | null,
): void {
    editorBinding = binding;
    shownByBuffer.clear();
}

function bufferIdOf(pathOrBufferId: string): string {
    return fromSessionBufferPath(pathOrBufferId) ?? pathOrBufferId;
}

/** Keep the doc and undo history of a buffer whose id changed. */
export function renameSessionDoc(
    oldBufferId: string,
    newBufferId: string,
): void {
    editorBinding?.rename(oldBufferId, newBufferId);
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
    edits: readonly SourceEdit[],
    owner?: string,
): boolean {
    return writeFromControl(
        () =>
            editorBinding?.applyCodePreviewEdits(
                bufferIdOf(pathOrBufferId),
                edits,
                { owner },
            ) ?? false,
    );
}

/** Read a buffer's current Monaco model text (including any active live preview). */
export function getSessionModelText(pathOrBufferId: string): string | null {
    return editorBinding?.getModelText(bufferIdOf(pathOrBufferId)) ?? null;
}

/** The literals known to be in `source`, the text `bufferId`'s model shows. */
function shownIn(bufferId: string, source: string): ShownLiterals {
    const last = shownByBuffer.get(bufferId);
    return last?.text === source ? last : new ShownLiterals(source);
}

/**
 * Whether the literals that `intent` writes are known to be in `bufferPath`'s
 * model, from previewing the control in the text that it still shows.
 */
export function isPreviewWritable(
    bufferPath: string,
    intent: SemanticControlIntent,
): boolean {
    const source = getSessionModelText(bufferPath);
    return (
        source !== null && shownIn(bufferIdOf(bufferPath), source).holds(intent)
    );
}

interface IntentPreview {
    /** The call offset in the model text for intents anchored to a call (EQ, keyframes). */
    resolvedAnchor?: number;
    style?: CodeStyle;
    /** A peer's control lock, for a remote preview. */
    owner?: string;
    /** Finds what `intent` changes in the model text, by its names unless given. */
    commit?: (source: string) => ComputedControlCommit;
}

/** What previewing `edit`, which sets a control's value in `source`, commits. */
export function commitOfEdit(
    source: string,
    edit: SourceEdit,
): ComputedControlCommit {
    return {
        edits: [edit],
        result:
            source.slice(edit.start, edit.end) === edit.text
                ? { applied: false, reason: 'no-change' }
                : { applied: true },
    };
}

/**
 * Preview `intent` on `bufferPath`'s model without touching its `Y.Doc`.
 * Returns true when the model shows the intent. Reading the patch takes longer
 * than a frame of a drag, so it is read only where no earlier step has found
 * the control's literals, or other text has changed since.
 */
export function previewSemanticIntent(
    bufferPath: string,
    intent: SemanticControlIntent,
    {
        commit = (source) =>
            computeSemanticControlCommit(source, intent, {
                resolvedAnchor,
                style,
            }),
        owner,
        resolvedAnchor,
        style,
    }: IntentPreview,
): boolean {
    const source = getSessionModelText(bufferPath);
    if (source === null) {
        return false;
    }
    const bufferId = bufferIdOf(bufferPath);
    const shown = shownIn(bufferId, source);
    const known = shown.editsOf(intent);
    if (known) {
        const isShown = applySessionCodePreview(bufferPath, known, owner);
        if (isShown) {
            shownByBuffer.set(bufferId, shown.after(known));
        }
        return isShown;
    }
    const { edits = [], result } = commit(source);
    if (!result.applied && result.reason !== 'no-change') {
        return false;
    }
    const made = result.applied ? edits : [];
    if (!applySessionCodePreview(bufferPath, made, owner)) {
        return false;
    }
    const next = shown.after(made);
    // Setting it once more changes nothing, and tells where the values are.
    const { edits: written, scale } = commit(next.text);
    if (literalTexts(intent, scale)) {
        const anchor =
            resolvedAnchor ??
            ('anchorOffset' in intent ? intent.anchorOffset : undefined);
        next.learn(intent, {
            places: literalPlaces(next.text, intent, anchor, written),
            scale,
        });
    }
    shownByBuffer.set(bufferId, next);
    return true;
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
