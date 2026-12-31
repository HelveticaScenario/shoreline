import {
    fromSessionRelativePath,
    isSessionUntitledPath,
    normalizeSessionRelPath,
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
}

let state: BridgeState = {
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
    state = { snapshot };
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

/** Settles once the session this window asked to host is up or has failed. */
let hosting: Promise<void> | null = null;

/** Holds new tabs, through `hostedSessionReady`, until `start` settles. */
export async function whileHosting<T>(start: Promise<T>): Promise<T> {
    const settled = start.then(
        () => {},
        () => {},
    );
    hosting = settled;
    try {
        return await start;
    } finally {
        if (hosting === settled) {
            hosting = null;
        }
    }
}

/**
 * While this window's hosted session is being created, resolves once it is up
 * or has failed; otherwise null. The session shares the tabs that were open as
 * that began, and closes any other when it is up.
 */
export function hostedSessionReady(): Promise<void> | null {
    if (hosting) {
        return hosting;
    }
    const isCreating = () =>
        state.snapshot.role === 'host' &&
        state.snapshot.status === 'connecting';
    if (!isCreating()) {
        return null;
    }
    return new Promise((resolve) => {
        const unsubscribe = subscribeSessionBridge(() => {
            if (!isCreating()) {
                unsubscribe();
                resolve();
            }
        });
    });
}

/**
 * Names the session this window is in, or null outside one. Compare it across
 * an await: in another session the same buffer id can name another buffer.
 */
export function currentSessionKey(): string | null {
    const { roomCode, selfId } = state.snapshot;
    return isInMultiplayerSession() ? `${roomCode}/${selfId}` : null;
}

export function isGuestSession(): boolean {
    return (
        state.snapshot.status === 'connected' && state.snapshot.role === 'guest'
    );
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

/** Whether the session this window is in shares `filePath`, so that the
 *  session renames and moves it. */
export function isSharedFile(filePath: string): boolean {
    const relative = activeSessionBufferPath(filePath);
    if (relative === null || isSessionUntitledPath(relative)) {
        return false;
    }
    try {
        normalizeSessionRelPath(relative);
        return true;
    } catch {
        return false;
    }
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

/**
 * Whether only the host can save, rename or delete this buffer or path: it is
 * shared in a session this window has joined as a guest.
 */
export function isManagedByHost(
    bufferIdOrPath: string | undefined,
    snapshot: SessionSnapshot = state.snapshot,
): boolean {
    return (
        snapshot.status === 'connected' &&
        snapshot.role === 'guest' &&
        toSessionRelativePath(snapshot.workspaceRoot, bufferIdOrPath) !== null
    );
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

// ---------------------------------------------------------------------------
// Semantic control commit transport
// ---------------------------------------------------------------------------

export function commitSessionControl(
    intent: SemanticControlIntent,
): Promise<ControlCommitResult> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.session) {
        return Promise.resolve({ applied: false, reason: 'missing' as const });
    }
    return api.session.commitControl(intent).catch(() => ({
        applied: false,
        reason: 'unreachable' as const,
    }));
}

export function sendSessionLiveControl(event: SessionControlApplyEvent): void {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.session) {
        return;
    }
    void api.session.sendLiveControl(event).catch(() => {});
}
