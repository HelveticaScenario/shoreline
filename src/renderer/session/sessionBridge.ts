import {
    fromSessionRelativePath,
    toSessionRelativePath,
} from '../../shared/sessionPaths';
import type {
    ControlCommitResult,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { unformatPath } from '../components/monaco/monacoHelpers';

const DISCONNECTED_SNAPSHOT: SessionSnapshot = {
    clockOffsetMs: 0,
    fileTree: [],
    hostName: null,
    peers: [],
    role: null,
    roomCode: null,
    selfId: null,
    selfName: '',
    status: 'disconnected',
    workspaceRoot: null,
};

interface BridgeState {
    snapshot: SessionSnapshot;
    diverged: boolean;
}

let state: BridgeState = {
    diverged: false,
    snapshot: DISCONNECTED_SNAPSHOT,
};

const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) {
        listener();
    }
}

export function subscribeSessionBridge(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getSessionBridgeState(): BridgeState {
    return state;
}

export function setSessionSnapshot(snapshot: SessionSnapshot): void {
    const connected = snapshot.status === 'connected';
    const diverged = connected ? state.diverged : false;
    state = { diverged, snapshot };
    if (snapshot.status !== 'connected') {
        clearSessionCursors();
    } else {
        // Prune cursors for peers that left the session.
        const liveIds = new Set(snapshot.peers.map((p) => p.id));
        let changed = false;
        for (const id of cursors.keys()) {
            if (!liveIds.has(id)) {
                cursors.delete(id);
                changed = true;
            }
        }
        if (changed) {
            notifyCursors();
        }
    }
    notify();
}

export function isInMultiplayerSession(): boolean {
    return (
        state.snapshot.status === 'connected' && state.snapshot.role !== null
    );
}

export function isGuestSession(): boolean {
    return (
        state.snapshot.status === 'connected' && state.snapshot.role === 'guest'
    );
}

let activeControlDrags = 0;

export function markLocalControlsDiverged(): void {
    if (!isInMultiplayerSession() || state.diverged) {
        return;
    }
    state = { ...state, diverged: true };
    notify();
}

export function setControlDragActive(active: boolean): void {
    activeControlDrags = active
        ? activeControlDrags + 1
        : Math.max(0, activeControlDrags - 1);
}

export function clearLocalControlsDiverged(force = false): void {
    if (!state.diverged || (!force && activeControlDrags > 0)) {
        return;
    }
    state = { ...state, diverged: false };
    notify();
}

const pendingAutoClaims = new Set<Promise<unknown>>();

export function trackPendingAutoClaim(promise: Promise<unknown>): void {
    pendingAutoClaims.add(promise);
    void promise.finally(() => {
        pendingAutoClaims.delete(promise);
    });
}

export async function flushPendingAutoClaims(timeoutMs = 500): Promise<void> {
    if (pendingAutoClaims.size === 0) {
        return;
    }
    const snapshot = [...pendingAutoClaims];
    await Promise.race([
        Promise.allSettled(snapshot),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
}

// ---------------------------------------------------------------------------
// Dedicated high-frequency cursor store (decoupled from SessionSnapshot so
// peer cursor movements never trigger React re-renders of `<App />`).
// ---------------------------------------------------------------------------

const cursors = new Map<string, RemoteCursorState>();
const cursorListeners = new Set<() => void>();

function notifyCursors(): void {
    for (const listener of cursorListeners) {
        listener();
    }
}

export function subscribeSessionCursors(listener: () => void): () => void {
    cursorListeners.add(listener);
    return () => {
        cursorListeners.delete(listener);
    };
}

export function getSessionCursors(): ReadonlyMap<string, RemoteCursorState> {
    return cursors;
}

export function updateSessionPeerCursor(
    peerId: string,
    cursor: RemoteCursorState | null,
): void {
    if (cursor) {
        cursors.set(peerId, cursor);
    } else {
        cursors.delete(peerId);
    }
    notifyCursors();
}

export function clearSessionCursors(): void {
    if (cursors.size === 0) {
        return;
    }
    cursors.clear();
    notifyCursors();
}

// ---------------------------------------------------------------------------
// Path helpers (backed by `src/shared/sessionPaths.ts`)
// ---------------------------------------------------------------------------

export function toSessionBufferPath(
    filePath: string | null | undefined,
): string | null {
    return toSessionRelativePath(state.snapshot.workspaceRoot, filePath);
}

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

export function modelUriToSessionBufferPath(
    uri: { fsPath?: string; path?: string } | null | undefined,
): string | null {
    const raw = uri?.fsPath ?? uri?.path;
    if (!raw) {
        return null;
    }
    return toSessionBufferPath(unformatPath(raw));
}

export function activeSessionBufferPath(
    filePath: string | null | undefined,
): string | null {
    return isInMultiplayerSession() ? toSessionBufferPath(filePath) : null;
}

export function fromSessionBufferPath(relativePath: string): string | null {
    return fromSessionRelativePath(state.snapshot.workspaceRoot, relativePath);
}

// ---------------------------------------------------------------------------
// Remote-apply guard & Yjs Undo/Redo hook (registered by useSessionEditorSync)
// ---------------------------------------------------------------------------

let applyingRemoteCount = 0;

export function isSessionApplyingRemote(): boolean {
    return applyingRemoteCount > 0;
}

export function setSessionApplyingRemote(active: boolean): void {
    applyingRemoteCount = active
        ? applyingRemoteCount + 1
        : Math.max(0, applyingRemoteCount - 1);
}

type SessionUndoRedoHandler = (command: 'undo' | 'redo') => boolean;
let undoRedoHandler: SessionUndoRedoHandler | null = null;

export function setSessionUndoRedoHandler(
    handler: SessionUndoRedoHandler | null,
): void {
    undoRedoHandler = handler;
}

/** Route Undo/Redo through `Y.UndoManager` when editing a session file. Returns true if handled. */
export function runSessionUndoRedo(command: 'undo' | 'redo'): boolean {
    if (!undoRedoHandler) {
        return false;
    }
    return undoRedoHandler(command);
}

type SessionResyncModelHandler = (bufferPath: string) => void;
let resyncModelHandler: SessionResyncModelHandler | null = null;

export function setSessionResyncModelHandler(
    handler: SessionResyncModelHandler | null,
): void {
    resyncModelHandler = handler;
}

/** Reconcile a local Monaco model back to its authoritative `Y.Doc` text. */
export function resyncSessionModel(bufferPath: string): void {
    resyncModelHandler?.(bufferPath);
}

type SessionSyncPreviewHandler = (bufferPath: string) => boolean;
let syncPreviewHandler: SessionSyncPreviewHandler | null = null;

export function setSessionSyncPreviewHandler(
    handler: SessionSyncPreviewHandler | null,
): void {
    syncPreviewHandler = handler;
}

/**
 * Synchronously commit a local Monaco preview diff (from an active continuous
 * control drag) into the buffer's `Y.Doc` under `LOCAL_ORIGIN`, eliminating
 * any async desync window between Monaco and Yjs on pointer release and
 * creating one single atomic undo step on mouse-up.
 */
export function syncLocalPreviewToYjs(bufferPath: string): boolean {
    return syncPreviewHandler ? syncPreviewHandler(bufferPath) : false;
}

export interface SessionCodePreviewEdit {
    start: number;
    end: number;
    text: string;
}

type SessionCodePreviewHandler = (
    pathOrBufferId: string,
    edits: readonly SessionCodePreviewEdit[],
) => boolean;
let codePreviewHandler: SessionCodePreviewHandler | null = null;

export function setSessionCodePreviewHandler(
    handler: SessionCodePreviewHandler | null,
): void {
    codePreviewHandler = handler;
}

/**
 * Apply live preview edits directly to a buffer's Monaco model without
 * mutating `Y.Doc` or `Y.UndoManager` (used during continuous control drags on
 * both the dragging peer and remote peers).
 */
export function applySessionCodePreview(
    pathOrBufferId: string,
    edits: readonly SessionCodePreviewEdit[],
): boolean {
    return codePreviewHandler
        ? codePreviewHandler(pathOrBufferId, edits)
        : false;
}

type SessionModelTextGetter = (pathOrBufferId: string) => string | null;
let modelTextGetter: SessionModelTextGetter | null = null;

export function setSessionModelTextGetter(
    getter: SessionModelTextGetter | null,
): void {
    modelTextGetter = getter;
}

/** Read a buffer's current Monaco model text (including any active live preview). */
export function getSessionModelText(pathOrBufferId: string): string | null {
    return modelTextGetter ? modelTextGetter(pathOrBufferId) : null;
}

type ActiveSliderFlushHandler = () => void;
let activeSliderFlushHandler: ActiveSliderFlushHandler | null = null;

export function setActiveSliderFlushHandler(
    handler: ActiveSliderFlushHandler | null,
): void {
    activeSliderFlushHandler = handler;
}

/** Flush any in-progress local slider drag preview before running a patch. */
export function flushActiveSliderDrag(): void {
    activeSliderFlushHandler?.();
}

type RemoteUpdateListener = (bufferId: string) => void;
const remoteUpdateListeners = new Set<RemoteUpdateListener>();

export function subscribeRemoteBufferUpdate(
    listener: RemoteUpdateListener,
): () => void {
    remoteUpdateListeners.add(listener);
    return () => {
        remoteUpdateListeners.delete(listener);
    };
}

export function notifyRemoteBufferUpdate(bufferId: string): void {
    for (const listener of remoteUpdateListeners) {
        listener(bufferId);
    }
}

// ---------------------------------------------------------------------------
// Yjs RelativePosition encoder hook (registered by yjsModelBinding)
// ---------------------------------------------------------------------------

type RelPosEncoder = (
    bufferPath: string,
    offset: number,
) => number[] | undefined;

let relPosEncoder: RelPosEncoder | null = null;

export function setSessionRelPosEncoder(encoder: RelPosEncoder | null): void {
    relPosEncoder = encoder;
}

export function encodeSessionRelPos(
    bufferPath: string,
    offset: number,
): number[] | undefined {
    return relPosEncoder ? relPosEncoder(bufferPath, offset) : undefined;
}

type RelPosResolver = (
    bufferPath: string,
    bytes: readonly number[] | undefined,
) => number | null;
let relPosResolver: RelPosResolver | null = null;

export function setSessionRelPosResolver(
    resolver: RelPosResolver | null,
): void {
    relPosResolver = resolver;
}

export function resolveSessionRelPos(
    bufferPath: string,
    bytes: readonly number[] | undefined,
): number | null {
    return relPosResolver ? relPosResolver(bufferPath, bytes) : null;
}

// ---------------------------------------------------------------------------
// Always-on buffer CRDT hooks (state export for Host seeding + EditGesture undo)
// ---------------------------------------------------------------------------

type BufferStateEncoder = (
    bufferId: string,
    expectedContent?: string,
) => Uint8Array | null;
let bufferStateEncoder: BufferStateEncoder | null = null;

export function setBufferStateEncoder(
    encoder: BufferStateEncoder | null,
): void {
    bufferStateEncoder = encoder;
}

export function encodeBufferYjsState(
    bufferId: string,
    expectedContent?: string,
): Uint8Array | undefined {
    return bufferStateEncoder?.(bufferId, expectedContent) ?? undefined;
}

interface BufferGestureHook {
    runInGesture(
        uri: { fsPath?: string; path?: string; toString?: () => string } | null,
        isContinuation: boolean,
        fn: () => void,
    ): void;
    stopUndoCapturing(
        uri: { fsPath?: string; path?: string; toString?: () => string } | null,
    ): void;
}

let bufferGestureHook: BufferGestureHook | null = null;

export function setBufferGestureHook(hook: BufferGestureHook | null): void {
    bufferGestureHook = hook;
}

export function runBufferGestureEdit(
    uri: { fsPath?: string; path?: string; toString?: () => string } | null,
    isContinuation: boolean,
    fn: () => void,
): void {
    if (bufferGestureHook) {
        bufferGestureHook.runInGesture(uri, isContinuation, fn);
    } else {
        fn();
    }
}

export function stopBufferUndoCapturing(
    uri: { fsPath?: string; path?: string; toString?: () => string } | null,
): void {
    bufferGestureHook?.stopUndoCapturing(uri);
}

// ---------------------------------------------------------------------------
// Semantic control commit transport + test hook
// ---------------------------------------------------------------------------

type ControlCommitHandler = (
    intent: SemanticControlIntent,
) => Promise<ControlCommitResult>;

let commitHandlerOverride: ControlCommitHandler | null = null;

/** Test hook to intercept `commitSessionControl` without a browser `window`. */
export function setControlCommitHandler(
    handler: ControlCommitHandler | null,
): void {
    commitHandlerOverride = handler;
}

export function commitSessionControl(
    intent: SemanticControlIntent,
): Promise<ControlCommitResult> {
    if (commitHandlerOverride) {
        return commitHandlerOverride(intent);
    }
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.session) {
        return Promise.resolve({ applied: false, reason: 'missing' as const });
    }
    return api.session.commitControl(intent).catch(() => ({
        applied: false,
        reason: 'missing' as const,
    }));
}

type LiveControlHandler = (event: SessionControlApplyEvent) => void;
let liveControlHandlerOverride: LiveControlHandler | null = null;

/** Test hook to intercept `sendSessionLiveControl` without a browser `window`. */
export function setLiveControlHandler(
    handler: LiveControlHandler | null,
): void {
    liveControlHandlerOverride = handler;
}

export function sendSessionLiveControl(event: SessionControlApplyEvent): void {
    if (liveControlHandlerOverride) {
        liveControlHandlerOverride(event);
        return;
    }
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.session) {
        return;
    }
    void api.session.sendLiveControl(event).catch(() => {});
}

type ControlLockHandler = (
    bufferPath: string,
    controlId: string,
    locked: boolean,
) => void;
let controlLockHandlerOverride: ControlLockHandler | null = null;

/** Test hook to intercept `setSessionControlLock` without a browser `window`. */
export function setControlLockHandler(
    handler: ControlLockHandler | null,
): void {
    controlLockHandlerOverride = handler;
}

export function setSessionControlLock(
    bufferPath: string,
    controlId: string,
    locked: boolean,
): void {
    if (controlLockHandlerOverride) {
        controlLockHandlerOverride(bufferPath, controlId, locked);
        return;
    }
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.session) {
        return;
    }
    void api.session
        .setControlLock(bufferPath, controlId, locked)
        .catch(() => {});
}

export interface RemoteControlLockInfo {
    peerId: string;
    name: string;
    color: string;
}

/**
 * Returns the remote peer currently holding a lock on `(bufferPath, controlId)`,
 * or null if unlocked or held by the local user.
 */
export function getRemoteControlLock(
    snapshot: SessionSnapshot,
    bufferPath: string | null | undefined,
    controlId: string,
): RemoteControlLockInfo | null {
    if (snapshot.status !== 'connected' || !bufferPath) {
        return null;
    }
    const lock = snapshot.controlLocks?.[bufferPath]?.[controlId];
    if (!lock || lock.peerId === snapshot.selfId) {
        return null;
    }
    const peer = snapshot.peers.find((p) => p.id === lock.peerId);
    return {
        color: peer?.color ?? '#f29d5e',
        name: peer?.name ?? 'Peer',
        peerId: lock.peerId,
    };
}
