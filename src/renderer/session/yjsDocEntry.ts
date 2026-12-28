import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';
import type { EditKind } from '../../shared/sessionTypes';
import type { LocalEdit } from './yjsModelOps';
import type { PreviewRegion } from './yjsPreviewRegions';
import { rememberOthers } from './yjsUndoMemory';

export const CONTENT_KEY = 'content';
export const LOCAL_ORIGIN = 'monaco-local';
/** An edit that a control wrote, rather than typing. */
export const CONTROL_ORIGIN = 'monaco-control';
/** An edit that formatting made. */
export const FORMAT_ORIGIN = 'monaco-format';
export const REMOTE_ORIGIN = 'session-remote';
export const HYDRATE_ORIGIN = 'session-hydrate';
const DEFAULT_UNDO_CAPTURE_MS = 500;

export interface RendererDocEntry {
    path: string;
    doc: Y.Doc;
    text: Y.Text;
    undoManager: Y.UndoManager;
    hydrated: boolean;
    /** A `hydrateDoc` round trip is in flight for this entry. */
    hydrating: boolean;
    sessionBound: boolean;
    hydrateGen: number;
    lastEditKind: 'typing' | 'gesture' | 'format' | null;
    preHydrateText: string | null;
    /** The uncommitted previews the model shows over the doc. */
    previewRegions: readonly PreviewRegion[];
    pendingLocal: LocalEdit[];
    pendingRemote: Uint8Array[];
    disposed: boolean;
}

const KIND_BY_ORIGIN: ReadonlyMap<unknown, EditKind> = new Map([
    [LOCAL_ORIGIN, 'typing'],
    [CONTROL_ORIGIN, 'control'],
    [FORMAT_ORIGIN, 'format'],
]);

/**
 * What undoing a step can be: the last of these that is in it. A control's write
 * changes code, so the layout made with it is the control's.
 */
const UNDO_KINDS = ['format', 'control', 'undo'] as const;
type UndoKind = (typeof UNDO_KINDS)[number];
/** Where an undo step keeps its `UndoKind`. */
const UNDO_KIND = 'undo-kind';

/** What undoing an edit of `kind` is. Only undoing typing is a kind of its own. */
const undoKindOf = (kind: EditKind): UndoKind =>
    kind === 'typing' || kind === 'redo' ? 'undo' : kind;

/** What made a change from `origin`. */
function kindOf(undoManager: Y.UndoManager, origin: unknown): EditKind {
    if (origin !== undoManager) {
        return KIND_BY_ORIGIN.get(origin) ?? 'typing';
    }
    const kind: UndoKind =
        undoManager.currStackItem?.meta.get(UNDO_KIND) ?? 'undo';
    return kind === 'undo' && undoManager.redoing ? 'redo' : kind;
}

/** A fresh `Y.Doc`, its content text, and an undo manager tracking only local edits. */
export function createDocParts(): Pick<
    RendererDocEntry,
    'doc' | 'text' | 'undoManager'
> {
    const doc = new Y.Doc();
    const text = doc.getText(CONTENT_KEY);
    const undoManager = new Y.UndoManager(text, {
        captureTimeout: DEFAULT_UNDO_CAPTURE_MS,
        trackedOrigins: new Set(KIND_BY_ORIGIN.keys()),
    });
    rememberOthers(undoManager, text);
    undoManager.on('stack-item-added', ({ origin, stackItem }) => {
        stackItem.meta.set(UNDO_KIND, undoKindOf(kindOf(undoManager, origin)));
    });
    undoManager.on('stack-item-updated', ({ origin, stackItem }) => {
        const kinds: UndoKind[] = [
            stackItem.meta.get(UNDO_KIND),
            undoKindOf(kindOf(undoManager, origin)),
        ];
        stackItem.meta.set(
            UNDO_KIND,
            UNDO_KINDS.findLast((kind) => kinds.includes(kind)),
        );
    });
    return { doc, text, undoManager };
}

export function createDocEntry(
    relPath: string,
    preHydrateText: string | null,
): RendererDocEntry {
    return {
        ...createDocParts(),
        disposed: false,
        hydrated: false,
        hydrateGen: 0,
        hydrating: false,
        lastEditKind: null,
        path: relPath,
        pendingLocal: [],
        pendingRemote: [],
        preHydrateText,
        previewRegions: [],
        sessionBound: false,
    };
}

/** Swap in a fresh doc and undo manager, destroying the old ones; the caller wires observers. */
export function replaceDocParts(entry: RendererDocEntry): void {
    entry.undoManager.destroy();
    entry.doc.destroy();
    Object.assign(entry, createDocParts());
}

export interface EntryObservers {
    /** Whether a local update should go to the session. */
    shouldSend: () => boolean;
    sendUpdate: (relPath: string, update: Uint8Array, kind: EditKind) => void;
    onRemoteDelta: (
        relPath: string,
        delta: Y.YTextEvent['delta'],
        fullText: string,
    ) => void;
}

export function wireEntryObservers(
    entry: RendererDocEntry,
    observers: EntryObservers,
): void {
    const { doc, text, undoManager } = entry;
    doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (
            (KIND_BY_ORIGIN.has(origin) || origin === undoManager) &&
            observers.shouldSend()
        ) {
            observers.sendUpdate(
                entry.path,
                update,
                kindOf(undoManager, origin),
            );
        }
    });

    text.observe((yEvent, tx) => {
        if (KIND_BY_ORIGIN.has(tx.origin) || tx.origin === HYDRATE_ORIGIN) {
            return;
        }
        observers.onRemoteDelta(entry.path, yEvent.delta, text.toJSON());
    });
}

/**
 * Make an unhydrated doc usable locally by seeding it from `text`, the model
 * text, which already holds every keystroke queued in `pendingLocal`.
 */
export function settleEntryFromText(
    entry: RendererDocEntry,
    text: string,
): void {
    if (entry.hydrated) {
        return;
    }
    if (entry.text.toJSON() !== text) {
        entry.doc.transact(() => {
            if (entry.text.length > 0) {
                entry.text.delete(0, entry.text.length);
            }
            if (text.length > 0) {
                entry.text.insert(0, text);
            }
        }, HYDRATE_ORIGIN);
    }
    entry.pendingLocal.length = 0;
    entry.hydrated = true;
}

/** Seed a solo doc from its model text and mark it hydrated. */
export function seedSoloEntry(
    entry: RendererDocEntry,
    preHydrateText: string | null,
): void {
    if (preHydrateText && preHydrateText.length > 0) {
        entry.doc.transact(() => {
            entry.text.insert(0, preHydrateText);
        }, HYDRATE_ORIGIN);
    }
    entry.hydrated = true;
}

/**
 * Full Yjs state of a hydrated buffer, or `null` when `expectedContent` is
 * given and the doc does not hold it (e.g. a background buffer changed on disk).
 */
export function encodeEntryState(
    entry: RendererDocEntry | undefined,
    expectedContent?: string,
): Uint8Array | null {
    if (!entry || entry.disposed || !entry.hydrated) {
        return null;
    }
    if (
        expectedContent !== undefined &&
        entry.text.toJSON() !== normalizeLf(expectedContent)
    ) {
        return null;
    }
    return Y.encodeStateAsUpdate(entry.doc);
}
