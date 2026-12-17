import {
    findModuleCallIndex,
    findScopeCallIndex,
} from '../../shared/sessionAst';
import type {
    ControlCommitResult,
    SemanticControlIntent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { unformatPath } from '../components/monaco/monacoHelpers';

export { findModuleCallIndex, findScopeCallIndex };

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
    const diverged = snapshot.status === 'connected' ? state.diverged : false;
    state = { diverged, snapshot };
    notify();
}

export function isInMultiplayerSession(): boolean {
    return (
        state.snapshot.status === 'connected' && state.snapshot.role !== null
    );
}

export function markLocalControlsDiverged(): void {
    if (!isInMultiplayerSession() || state.diverged) {
        return;
    }
    state = { ...state, diverged: true };
    notify();
}

export function clearLocalControlsDiverged(): void {
    if (!state.diverged) {
        return;
    }
    state = { ...state, diverged: false };
    notify();
}

const UNTITLED_RE = /^\/?untitled(?:-\d+|:)/i;

function normalizeSlashesAndDrive(p: string): string {
    const slashed = p.replace(/\\/g, '/');
    // Normalize Windows drive letter casing (e.g. `c:/...` and `C:/...`).
    return /^\/?[a-zA-Z]:\//.test(slashed)
        ? slashed.replace(
              /^\/?([a-zA-Z]):\//,
              (_, d: string) => `${d.toUpperCase()}:/`,
          )
        : slashed;
}

/**
 * Convert a buffer's absolute path (or workspace-relative path) into a POSIX
 * workspace-relative path for session RPCs. Returns null for untitled buffers
 * or paths outside the active session workspace.
 */
export function toSessionBufferPath(
    filePath: string | null | undefined,
): string | null {
    if (!filePath) {
        return null;
    }
    const normalized = normalizeSlashesAndDrive(filePath);
    if (UNTITLED_RE.test(normalized)) {
        return null;
    }
    const rootRaw = state.snapshot.workspaceRoot;
    if (rootRaw) {
        const root = normalizeSlashesAndDrive(rootRaw).replace(/\/+$/, '');
        if (normalized.startsWith(root + '/')) {
            const rel = normalized.slice(root.length + 1);
            return rel && !UNTITLED_RE.test(rel) ? rel : null;
        }
    }
    if (!normalized.startsWith('/') && !/^[A-Z]:\//.test(normalized)) {
        return normalized;
    }
    return null;
}

/**
 * Convert a Monaco model URI (which carries the synthetic `.mts` suffix added
 * by `formatPath`) into a session workspace-relative path, or `null` for
 * untitled / out-of-workspace models.
 */
export function modelUriToSessionBufferPath(
    uri: { fsPath?: string; path?: string } | null | undefined,
): string | null {
    const raw = uri?.fsPath ?? uri?.path;
    if (!raw) {
        return null;
    }
    return toSessionBufferPath(unformatPath(raw));
}

/**
 * Returns the workspace-relative path iff we are connected to a multiplayer
 * session AND `filePath` belongs to the session workspace; `null` otherwise.
 */
export function activeSessionBufferPath(
    filePath: string | null | undefined,
): string | null {
    return isInMultiplayerSession() ? toSessionBufferPath(filePath) : null;
}

/**
 * Convert a session workspace-relative path into an absolute buffer path
 * matching `toAbsoluteWorkspacePath` separator conventions (`/`).
 */
export function fromSessionBufferPath(relativePath: string): string | null {
    const root = state.snapshot.workspaceRoot;
    if (!root) {
        return null;
    }
    const cleanRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
    const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    return `${cleanRoot}/${cleanRel}`;
}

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
