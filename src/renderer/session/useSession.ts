import {
    useEffect,
    useEffectEvent,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import {
    fromUntitledSessionPath,
    isSessionUntitledPath,
    toSessionRelativePath,
} from '../../shared/sessionPaths';
import type {
    HostSessionOptions,
    InitialHostBuffer,
    JoinSessionOptions,
    SessionControlApplyEvent,
    SessionNotice,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { getBufferId } from '../app/buffers';
import electronAPI from '../electronAPI';
import type { EditorBuffer } from '../types/editor';
import {
    fromSessionBufferPath,
    getSessionBridgeState,
    setSessionSnapshot,
    subscribeSessionBridge,
    toSessionBufferPath,
    updateSessionPeerCursor,
} from './sessionBridge';
import { encodeBufferYjsState } from './sessionBufferHooks';

interface UseSessionParams {
    buffers: EditorBuffer[];
    activeBufferId: string | undefined;
    /** The buffer the playing patch was run from: its path identity and stable id. */
    running: { bufferId: string | null; sourceId: string | null };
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
        savedContent: string,
        activate: boolean,
    ) => void;
    onRemoteBufferClosed: (bufferId: string) => void;
    onNotice: (notice: SessionNotice) => void;
    onGuestSessionEnter: () => void;
    onGuestSessionLeave: () => void;
    onError?: (message: string) => void;
}

/** `buf` as the host shares it under the session path `path`. */
function toHostBuffer(buf: EditorBuffer, path: string): InitialHostBuffer {
    const yjsState = encodeBufferYjsState(getBufferId(buf), buf.content);
    const unsaved = buf.kind === 'untitled' && buf.dirty ? '' : buf.content;
    return {
        content: buf.content,
        path,
        savedContent:
            buf.kind === 'file' ? (buf.savedContent ?? buf.content) : unsaved,
        ...(yjsState ? { yjsState } : {}),
    };
}

/**
 * The highest number any buffer's id takes. A file saved from an untitled
 * buffer keeps the id, so a new untitled buffer must not take it.
 */
const lastUntitledNumber = (buffers: readonly EditorBuffer[]): number =>
    Math.max(
        0,
        ...buffers.map((b) => Number(/^untitled-(\d+)$/.exec(b.id)?.[1] ?? 0)),
    );

/**
 * Connects the renderer to the main-process `SessionManager`, keeping
 * `sessionBridge` synchronized and forwarding synced playback, open editors,
 * and file events.
 */
export function useSession({
    buffers,
    activeBufferId,
    running,
    workspaceRoot,
    onRemoteControlApply,
    onRemotePlayback,
    onRemoteFileSaved,
    onRemotePathRenamed,
    onRemotePathDeleted,
    onRemoteFileOpened,
    onRemoteUntitledOpened,
    onRemoteBufferClosed,
    onNotice,
    onGuestSessionEnter,
    onGuestSessionLeave,
    onError,
}: UseSessionParams) {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );

    /** Whether `snapshot` says which session, if any, the window is in. */
    const [isLoaded, setIsLoaded] = useState(false);

    const prevRoleRef = useRef(snapshot.role);
    const prevStatusRef = useRef(snapshot.status);
    const prevErrorRef = useRef(snapshot.error);
    const receivedPushRef = useRef(false);
    const inFlightRemoteOpensRef = useRef(new Set<string>());
    const syncGenRef = useRef(0);
    /** Every tab this session has listed. */
    const listedRef = useRef(new Set<string>());

    const handleState = useEffectEvent((next: typeof snapshot) => {
        const prevRole = prevRoleRef.current;
        const prevStatus = prevStatusRef.current;
        const prevError = prevErrorRef.current;
        prevRoleRef.current = next.role;
        prevStatusRef.current = next.status;
        prevErrorRef.current = next.error;

        setSessionSnapshot(next);
        if (next.status !== 'connected') {
            listedRef.current.clear();
        }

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
        onRemotePlayback(command);
    });

    const handleNotice = useEffectEvent((notice: SessionNotice) => {
        onNotice(notice);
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

    /** Open the session editor `rel` as a local tab, unless a newer
     *  session sync starts while its content loads. */
    const openSessionPath = async (
        rel: string,
        activate: boolean,
    ): Promise<void> => {
        const gen = syncGenRef.current;
        const loaded = await electronAPI.session.openFile(rel);
        if (syncGenRef.current !== gen) {
            return;
        }
        if (isSessionUntitledPath(rel)) {
            const id = fromUntitledSessionPath(rel);
            if (id) {
                onRemoteUntitledOpened(
                    id,
                    loaded.content,
                    loaded.savedContent,
                    activate,
                );
            }
            return;
        }
        const abs = fromSessionBufferPath(rel);
        if (abs) {
            onRemoteFileOpened(
                abs,
                loaded.content,
                loaded.savedContent,
                activate,
            );
        }
    };

    const reconcileOpenEditors = useEffectEvent(
        (openEditors: readonly string[], hostActive: string | null) => {
            const targetSet = new Set(openEditors);

            const localByRel = new Map<string, EditorBuffer>();
            for (const buf of buffers) {
                const rel = toSessionBufferPath(getBufferId(buf));
                if (rel) {
                    localByRel.set(rel, buf);
                }
            }

            // 1. Close local session buffers removed from the shared list. One
            // the host opened before the session connected was never listed.
            for (const rel of openEditors) {
                listedRef.current.add(rel);
            }
            for (const [rel, buf] of localByRel) {
                if (targetSet.has(rel)) {
                    continue;
                }
                if (snapshot.role === 'host' && !listedRef.current.has(rel)) {
                    listedRef.current.add(rel);
                    void electronAPI.session
                        .shareBuffer(toHostBuffer(buf, rel))
                        .catch(() => {});
                } else {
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
                    inFlightRemoteOpensRef.current.has(rel)
                ) {
                    continue;
                }
                const activate = !hasLocalSessionTab && rel === preferredActive;
                inFlightRemoteOpensRef.current.add(rel);
                void openSessionPath(rel, activate)
                    .catch(() => {})
                    .finally(() => {
                        inFlightRemoteOpensRef.current.delete(rel);
                    });
            }
        },
    );

    // Every snapshot carries a fresh `openEditors` array, so the effect keys
    // on its contents.
    const openEditorsKey =
        snapshot.status === 'connected' && snapshot.openEditors
            ? snapshot.openEditors.join('\n')
            : null;

    useEffect(() => {
        if (snapshot.status !== 'connected' || openEditorsKey === null) {
            return;
        }
        reconcileOpenEditors(
            openEditorsKey === '' ? [] : openEditorsKey.split('\n'),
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
            .catch(() => {})
            .finally(() => setIsLoaded(true));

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
        const offNotice = electronAPI.session.onNotice((notice) =>
            handleNotice(notice),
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
            offNotice();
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
            initialBuffers.push(toHostBuffer(buf, rel));
        }
        const initialActiveEditor = activeBufferId
            ? toSessionRelativePath(workspaceRoot, activeBufferId)
            : null;
        const playingPath = running.bufferId
            ? toSessionRelativePath(workspaceRoot, running.bufferId)
            : null;
        return electronAPI.session.host({
            ...options,
            initialActiveEditor,
            initialBuffers,
            initialOpenEditors,
            initialPlaying: playingPath
                ? { path: playingPath, sourceId: running.sourceId }
                : null,
            lastUntitled: lastUntitledNumber(buffers),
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
        host,
        isLoaded,
        join,
        leave,
        openSessionPath,
        snapshot,
        updateName,
    };
}
