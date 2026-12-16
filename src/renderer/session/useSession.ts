import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import type {
    HostSessionOptions,
    JoinSessionOptions,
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
    toSessionBufferPath,
} from './sessionBridge';

interface UseSessionParams {
    buffers: EditorBuffer[];
    onRemotePlayback: (command: SessionPlaybackCommand) => void;
    onRemoteFileSaved: (absPath: string, content: string) => void;
    onGuestSessionTransition: () => void;
}

/**
 * Connects the renderer to the main-process `SessionManager`, keeping
 * `sessionBridge` synchronized and forwarding synced playback & save events.
 */
export function useSession({
    buffers,
    onRemotePlayback,
    onRemoteFileSaved,
    onGuestSessionTransition,
}: UseSessionParams) {
    const { diverged, snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );

    const prevRoleRef = useRef(snapshot.role);
    const prevStatusRef = useRef(snapshot.status);

    const handleState = useEffectEvent((next: typeof snapshot) => {
        const prevRole = prevRoleRef.current;
        const prevStatus = prevStatusRef.current;
        prevRoleRef.current = next.role;
        prevStatusRef.current = next.status;

        setSessionSnapshot(next);

        if (
            next.status === 'connected' &&
            next.role === 'host' &&
            prevStatus !== 'connected'
        ) {
            for (const buf of buffers) {
                if (buf.kind !== 'file') {
                    continue;
                }
                const rel = toSessionBufferPath(buf.filePath);
                if (rel) {
                    void electronAPI.session.seedHostBuffer(
                        rel,
                        buf.content,
                        buf.savedContent ?? buf.content,
                    );
                }
            }
        }

        const enteredGuest =
            next.status === 'connected' &&
            next.role === 'guest' &&
            !(prevStatus === 'connected' && prevRole === 'guest');
        const leftGuest =
            prevStatus === 'connected' &&
            prevRole === 'guest' &&
            next.status !== 'connected';
        if (enteredGuest || leftGuest) {
            onGuestSessionTransition();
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

    useEffect(() => {
        electronAPI.session
            .getState()
            .then((s) => handleState(s))
            .catch(() => {});

        const offState = electronAPI.session.onState((s) => handleState(s));
        const offPlayback = electronAPI.session.onPlayback((cmd) =>
            handlePlayback(cmd),
        );
        const offSaved = electronAPI.session.onFileSaved((ev) =>
            handleSaved(ev),
        );
        return () => {
            offState();
            offPlayback();
            offSaved();
        };
    }, []);

    const host = async (options: HostSessionOptions) => {
        const res = await electronAPI.session.host(options);
        handleState(res);
        return res;
    };

    const join = async (options: JoinSessionOptions) => {
        const res = await electronAPI.session.join(options);
        handleState(res);
        return res;
    };

    const leave = async () => {
        await electronAPI.session.leave();
    };

    return {
        diverged,
        host,
        join,
        leave,
        snapshot,
    };
}
