import { isIdentifier, parseShoreline, walkAst } from '@shoreline/lang';
import { calledName } from '../../lang/runTable/callAnchor';
import type {
    ControlCommitResult,
    SemanticControlIntent,
    SessionSnapshot,
} from '../../shared/sessionTypes';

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

/**
 * Convert a buffer's absolute path (or workspace-relative path) into a POSIX
 * workspace-relative path for session RPCs. Returns null for untitled buffers
 * or paths outside the session workspace.
 */
export function toSessionBufferPath(
    filePath: string | null | undefined,
): string | null {
    if (!filePath || filePath.startsWith('untitled:')) {
        return null;
    }
    const normalized = filePath.replace(/\\/g, '/');
    const root = state.snapshot.workspaceRoot
        ?.replace(/\\/g, '/')
        .replace(/\/+$/, '');
    if (root && normalized.startsWith(root + '/')) {
        return normalized.slice(root.length + 1);
    }
    if (!normalized.startsWith('/') && !/^[a-zA-Z]:\//.test(normalized)) {
        return normalized;
    }
    return null;
}

/** Convert a session workspace-relative path into an absolute buffer path. */
export function fromSessionBufferPath(relativePath: string): string | null {
    const root = state.snapshot.workspaceRoot;
    if (!root) {
        return null;
    }
    const sep = root.includes('\\') ? '\\' : '/';
    const cleanRoot = root.replace(/[\\/]+$/, '');
    const cleanRel = relativePath.replace(/^\/+/, '').replace(/\//g, sep);
    return `${cleanRoot}${sep}${cleanRel}`;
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

/**
 * Compute the 0-based source-order index of a module call (`$eq`/`.eq`,
 * `$keyframes`/`.keyframes`) whose callee starts at `anchorOffset`.
 */
export function findModuleCallIndex(
    source: string,
    globalName: string,
    anchorOffset: number,
): number {
    const methodName = globalName.startsWith('$')
        ? globalName.slice(1)
        : globalName;
    const parsed = parseShoreline(source, { cache: false });
    const anchors: number[] = [];
    walkAst(parsed.program, (node) => {
        if (node.type !== 'CallExpression' || node.optional) {
            return;
        }
        if (isIdentifier(node.callee) && node.callee.name === globalName) {
            anchors.push(node.callee.start);
        } else if (
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed
        ) {
            const called = calledName(node);
            if (called && called.name === methodName) {
                anchors.push(called.start);
            }
        }
    });
    anchors.sort((a, b) => a - b);
    return anchors.findIndex((a) => Math.abs(a - anchorOffset) <= 1);
}

/** Compute the 0-based source-order index of a `.scope(...)` call near `anchorOffset`. */
export function findScopeCallIndex(
    source: string,
    anchorOffset: number,
): number {
    const parsed = parseShoreline(source, { cache: false });
    const anchors: number[] = [];
    walkAst(parsed.program, (node) => {
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed
        ) {
            const called = calledName(node);
            if (called && called.name === 'scope') {
                anchors.push(called.start);
            }
        }
    });
    anchors.sort((a, b) => a - b);
    return anchors.findIndex((a) => Math.abs(a - anchorOffset) <= 1);
}
