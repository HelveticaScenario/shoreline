import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import {
    fromUntitledSessionPath,
    isSessionUntitledPath,
    toSessionRelativePath,
} from '../../shared/sessionPaths';
import type {
    HostSessionOptions,
    JoinSessionOptions,
    SessionControlApplyEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { getBufferId } from '../app/buffers';
import electronAPI from '../electronAPI';
import type { EditorBuffer } from '../types/editor';
import {
    clearLocalControlsDiverged,
    clearLocalSharedClose,
    clearLocalSharedOpen,
    encodeBufferYjsState,
    fromSessionBufferPath,
    getSessionBridgeState,
    isLocalSharedClosePending,
    isLocalSharedOpenPending,
    setSessionSnapshot,
    subscribeSessionBridge,
    toSessionBufferPath,
    updateSessionPeerCursor,
} from './sessionBridge';

interface UseSessionParams {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    workspaceRoot: string | null;
    onRemoteControlApply: (event: SessionControlApplyEvent) => void;
    onRemotePlayback: (command: SessionPlaybackCommand) => void;
    onRemoteFileSaved: (absPath: string, content: string) => void;
    onRemotePathRenamed: (oldAbsPath: string, newAbsPath: string) => void;
    onRemotePathDeleted: (absPath: string) => void;
    onRemoteFileOpened: (
        absPath: string,
        content: string,
        savedContent: string,
        activate: boolean,
    ) => void;
    onRemoteUntitledOpened: (
        id: string,
        content: string,
        activate: boolean,
    ) => void;
    onRemoteBufferClosed: (bufferId: string) => void;
    onGuestSessionEnter: () => void;
    onGuestSessionLeave: () => void;
    onError?: (message: string) => void;
}

/**
 * Connects the renderer to the main-process `SessionManager`, keeping
 * `sessionBridge` synchronized and forwarding synced playback, open editors,
 * and file events.
 */
export function useSession({
    buffers,
    activeBufferId,
    workspaceRoot,
    onRemoteControlApply,
    onRemotePlayback,
    onRemoteFileSaved,
    onRemotePathRenamed,
    onRemotePathDeleted,
    onRemoteFileOpened,
    onRemoteUntitledOpened,
    onRemoteBufferClosed,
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
    const inFlightRemoteOpensRef = useRef(new Set<string>());
    const syncGenRef = useRef(0);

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
            syncGenRef.current += 1;
            inFlightRemoteOpensRef.current.clear();
            onGuestSessionEnter();
        } else if (leftGuest) {
            syncGenRef.current += 1;
            inFlightRemoteOpensRef.current.clear();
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

    const reconcileOpenEditors = useEffectEvent(
        (openEditors: readonly string[], hostActive: string | null) => {
            const gen = syncGenRef.current;
            const targetSet = new Set(openEditors);

            // Settle any pending local open/close markers that the Host has reflected.
            for (const rel of openEditors) {
                clearLocalSharedOpen(rel);
            }
            const localByRel = new Map<string, EditorBuffer>();
            for (const buf of buffers) {
                const rel = toSessionBufferPath(getBufferId(buf));
                if (rel) {
                    localByRel.set(rel, buf);
                }
            }

            // 1. Close local session buffers removed from the shared openEditors list.
            for (const [rel, buf] of localByRel) {
                if (!targetSet.has(rel) && !isLocalSharedOpenPending(rel)) {
                    clearLocalSharedClose(rel);
                    onRemoteBufferClosed(getBufferId(buf));
                }
            }

            // 2. Open any shared editors missing locally (both files & untitled buffers).
            const hasLocalSessionTab =
                activeBufferId !== undefined &&
                toSessionBufferPath(activeBufferId) !== null;
            const preferredActive =
                hostActive && targetSet.has(hostActive)
                    ? hostActive
                    : (openEditors[0] ?? null);

            for (const rel of openEditors) {
                if (
                    localByRel.has(rel) ||
                    isLocalSharedClosePending(rel) ||
                    inFlightRemoteOpensRef.current.has(rel)
                ) {
                    continue;
                }
                const activate = !hasLocalSessionTab && rel === preferredActive;
                inFlightRemoteOpensRef.current.add(rel);
                void electronAPI.session
                    .openFile(rel)
                    .then((loaded) => {
                        if (syncGenRef.current !== gen) {
                            return;
                        }
                        if (isSessionUntitledPath(rel)) {
                            const id = fromUntitledSessionPath(rel);
                            if (id) {
                                onRemoteUntitledOpened(
                                    id,
                                    loaded.content,
                                    activate,
                                );
                            }
                        } else {
                            const abs = fromSessionBufferPath(rel);
                            if (abs) {
                                onRemoteFileOpened(
                                    abs,
                                    loaded.content,
                                    loaded.savedContent,
                                    activate,
                                );
                            }
                        }
                    })
                    .catch(() => {})
                    .finally(() => {
                        inFlightRemoteOpensRef.current.delete(rel);
                    });
            }
        },
    );

    const openEditorsKey =
        snapshot.status === 'connected' && snapshot.openEditors
            ? JSON.stringify(snapshot.openEditors)
            : '';

    useEffect(() => {
        if (snapshot.status !== 'connected' || !openEditorsKey) {
            return;
        }
        reconcileOpenEditors(
            JSON.parse(openEditorsKey) as string[],
            snapshot.hostActiveEditor ?? null,
        );
    }, [
        snapshot.status,
        snapshot.workspaceRoot,
        snapshot.hostActiveEditor,
        openEditorsKey,
    ]);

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
        const initialOpenEditors: string[] = [];
        for (const buf of buffers) {
            const bufId = getBufferId(buf);
            const rel = toSessionRelativePath(workspaceRoot, bufId);
            if (!rel) {
                continue;
            }
            initialOpenEditors.push(rel);
            const yjsState = encodeBufferYjsState(bufId, buf.content);
            initialBuffers.push({
                content: buf.content,
                path: rel,
                savedContent:
                    buf.kind === 'file'
                        ? (buf.savedContent ?? buf.content)
                        : '',
                ...(yjsState ? { yjsState } : {}),
            });
        }
        const initialActiveEditor = activeBufferId
            ? toSessionRelativePath(workspaceRoot, activeBufferId)
            : null;
        return electronAPI.session.host({
            ...options,
            initialActiveEditor,
            initialBuffers,
            initialOpenEditors,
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
