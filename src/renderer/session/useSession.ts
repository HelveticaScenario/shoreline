import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import type {
    HostSessionOptions,
    JoinSessionOptions,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import type { EditorBuffer } from '../types/editor';
import {
    clearLocalControlsDiverged,
    fromSessionBufferPath,
    getSessionBridgeState,
    setSessionSnapshot,
    subscribeSessionBridge,
} from './sessionBridge';

function toWorkspaceRelative(
    workspaceRoot: string | null,
    filePath: string,
): string | null {
    if (!workspaceRoot) {
        return null;
    }
    const cleanRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const cleanPath = filePath.replace(/\\/g, '/');
    const normRoot = /^[a-zA-Z]:\//.test(cleanRoot)
        ? cleanRoot[0].toUpperCase() + cleanRoot.slice(1)
        : cleanRoot;
    const normPath = /^[a-zA-Z]:\//.test(cleanPath)
        ? cleanPath[0].toUpperCase() + cleanPath.slice(1)
        : cleanPath;
    if (!normPath.startsWith(normRoot + '/')) {
        return null;
    }
    return normPath.slice(normRoot.length + 1) || null;
}

interface UseSessionParams {
    buffers: EditorBuffer[];
    workspaceRoot: string | null;
    onRemotePlayback: (command: SessionPlaybackCommand) => void;
    onRemoteFileSaved: (absPath: string, content: string) => void;
    onRemotePathRenamed: (oldAbsPath: string, newAbsPath: string) => void;
    onRemotePathDeleted: (absPath: string) => void;
    onGuestSessionEnter: () => void;
    onGuestSessionLeave: () => void;
    onError?: (message: string) => void;
}

/**
 * Connects the renderer to the main-process `SessionManager`, keeping
 * `sessionBridge` synchronized and forwarding synced playback & file events.
 */
export function useSession({
    buffers,
    workspaceRoot,
    onRemotePlayback,
    onRemoteFileSaved,
    onRemotePathRenamed,
    onRemotePathDeleted,
    onGuestSessionEnter,
    onGuestSessionLeave,
    onError,
}: UseSessionParams) {
    const { diverged, snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );

    const prevRoleRef = useRef(snapshot.role);
    const prevStatusRef = useRef(snapshot.status);
    const prevErrorRef = useRef(snapshot.error);
    const receivedPushRef = useRef(false);

    const handleState = useEffectEvent((next: typeof snapshot) => {
        const prevRole = prevRoleRef.current;
        const prevStatus = prevStatusRef.current;
        const prevError = prevErrorRef.current;
        prevRoleRef.current = next.role;
        prevStatusRef.current = next.status;
        prevErrorRef.current = next.error;

        setSessionSnapshot(next);

        const enteredGuest =
            next.status === 'connected' &&
            next.role === 'guest' &&
            !(prevStatus === 'connected' && prevRole === 'guest');
        const leftGuest =
            prevStatus === 'connected' &&
            prevRole === 'guest' &&
            next.status !== 'connected';
        if (enteredGuest) {
            onGuestSessionEnter();
        } else if (leftGuest) {
            onGuestSessionLeave();
        }

        if (
            next.status === 'disconnected' &&
            next.error &&
            next.error !== prevError &&
            prevStatus === 'connected'
        ) {
            onError?.(next.error);
        }
    });

    const handlePlayback = useEffectEvent((command: SessionPlaybackCommand) => {
        clearLocalControlsDiverged();
        onRemotePlayback(command);
    });

    const handleSaved = useEffectEvent(
        ({ filePath, content }: { filePath: string; content: string }) => {
            const absPath = fromSessionBufferPath(filePath);
            if (absPath) {
                onRemoteFileSaved(absPath, content);
            }
        },
    );

    const handlePathRenamed = useEffectEvent(
        ({ oldPath, newPath }: SessionPathRenamedEvent) => {
            const oldAbs = fromSessionBufferPath(oldPath);
            const newAbs = fromSessionBufferPath(newPath);
            if (oldAbs && newAbs) {
                onRemotePathRenamed(oldAbs, newAbs);
            }
        },
    );

    const handlePathDeleted = useEffectEvent(
        ({ path }: SessionPathDeletedEvent) => {
            const absPath = fromSessionBufferPath(path);
            if (absPath) {
                onRemotePathDeleted(absPath);
            }
        },
    );

    useEffect(() => {
        electronAPI.session
            .getState()
            .then((s) => {
                if (!receivedPushRef.current) {
                    handleState(s);
                }
            })
            .catch(() => {});

        const offState = electronAPI.session.onState((s) => {
            receivedPushRef.current = true;
            handleState(s);
        });
        const offPlayback = electronAPI.session.onPlayback((cmd) =>
            handlePlayback(cmd),
        );
        const offSaved = electronAPI.session.onFileSaved((ev) =>
            handleSaved(ev),
        );
        const offRenamed = electronAPI.session.onPathRenamed((ev) =>
            handlePathRenamed(ev),
        );
        const offDeleted = electronAPI.session.onPathDeleted((ev) =>
            handlePathDeleted(ev),
        );
        return () => {
            offState();
            offPlayback();
            offSaved();
            offRenamed();
            offDeleted();
        };
    }, []);

    const host = async (options: HostSessionOptions) => {
        const initialBuffers: NonNullable<
            HostSessionOptions['initialBuffers']
        > = [];
        for (const buf of buffers) {
            if (buf.kind !== 'file') {
                continue;
            }
            const rel = toWorkspaceRelative(workspaceRoot, buf.filePath);
            if (rel) {
                initialBuffers.push({
                    content: buf.content,
                    path: rel,
                    savedContent: buf.savedContent ?? buf.content,
                });
            }
        }
        return electronAPI.session.host({
            ...options,
            initialBuffers,
        });
    };

    const join = async (options: JoinSessionOptions) =>
        electronAPI.session.join(options);

    const leave = async () => {
        await electronAPI.session.leave();
    };

    const updateName = async (name: string) => {
        await electronAPI.session.updateName(name);
    };

    return {
        diverged,
        host,
        join,
        leave,
        snapshot,
        updateName,
    };
}
