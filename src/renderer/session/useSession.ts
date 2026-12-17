import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import { toSessionRelativePath } from '../../shared/sessionPaths';
import type {
    HostSessionOptions,
    JoinSessionOptions,
    SessionControlApplyEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import type { EditorBuffer } from '../types/editor';
import {
    clearLocalControlsDiverged,
    encodeBufferYjsState,
    fromSessionBufferPath,
    getSessionBridgeState,
    setSessionSnapshot,
    subscribeSessionBridge,
    updateSessionPeerCursor,
} from './sessionBridge';

interface UseSessionParams {
    buffers: EditorBuffer[];
    workspaceRoot: string | null;
    onRemoteControlApply: (event: SessionControlApplyEvent) => void;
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
    onRemoteControlApply,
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

    const handleControlApply = useEffectEvent(
        (event: SessionControlApplyEvent) => {
            onRemoteControlApply(event);
        },
    );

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
        const offCursor = electronAPI.session.onCursor(({ peerId, cursor }) => {
            updateSessionPeerCursor(peerId, cursor);
        });
        const offControlApply = electronAPI.session.onControlApply((ev) =>
            handleControlApply(ev),
        );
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
            offCursor();
            offControlApply();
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
            const rel = toSessionRelativePath(workspaceRoot, buf.filePath);
            if (rel) {
                const yjsState = encodeBufferYjsState(
                    buf.filePath,
                    buf.content,
                );
                initialBuffers.push({
                    content: buf.content,
                    path: rel,
                    savedContent: buf.savedContent ?? buf.content,
                    ...(yjsState ? { yjsState } : {}),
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

    const approveJoin = async (requestId: string) => {
        await electronAPI.session.approveJoin(requestId);
    };

    const denyJoin = async (requestId: string) => {
        await electronAPI.session.denyJoin(requestId);
    };

    return {
        approveJoin,
        denyJoin,
        diverged,
        host,
        join,
        leave,
        snapshot,
        updateName,
    };
}
