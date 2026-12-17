import { useEffect, useRef, useState } from 'react';
import { Check, Copy, LogOut, Radio, Users } from 'lucide-react';
import type {
    HostSessionOptions,
    JoinSessionOptions,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import './SessionControls.css';

interface SessionControlsProps {
    snapshot: SessionSnapshot;
    diverged: boolean;
    hasWorkspace: boolean;
    onHost: (options: HostSessionOptions) => Promise<SessionSnapshot>;
    onJoin: (options: JoinSessionOptions) => Promise<SessionSnapshot | null>;
    onLeave: () => Promise<void>;
    onSyncUpdate: () => void;
}

const DEFAULT_NAME_KEY = 'shoreline.session.displayName';

function loadDisplayName(): string {
    try {
        return localStorage.getItem(DEFAULT_NAME_KEY) || 'Musician';
    } catch {
        return 'Musician';
    }
}

export function SessionControls({
    snapshot,
    diverged,
    hasWorkspace,
    onHost,
    onJoin,
    onLeave,
    onSyncUpdate,
}: SessionControlsProps) {
    const [open, setOpen] = useState(false);
    const [mode, setMode] = useState<'host' | 'join'>('host');
    const [displayName, setDisplayName] = useState(loadDisplayName);
    const [roomCode, setRoomCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(
        () => () => {
            if (copyTimerRef.current) {
                clearTimeout(copyTimerRef.current);
            }
        },
        [],
    );

    useEffect(() => {
        if (!open) {
            return;
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !busy) {
                setOpen(false);
            }
        };
        const onPointerDown = (e: PointerEvent) => {
            if (
                !busy &&
                containerRef.current &&
                !containerRef.current.contains(e.target as Node)
            ) {
                setOpen(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('pointerdown', onPointerDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('pointerdown', onPointerDown);
        };
    }, [open, busy]);

    const saveName = (name: string) => {
        setDisplayName(name);
        try {
            localStorage.setItem(DEFAULT_NAME_KEY, name);
        } catch {
            // Ignore storage errors in restricted contexts.
        }
    };

    const handleHost = async () => {
        if (busy || !hasWorkspace) {
            return;
        }
        setBusy(true);
        setError(null);
        const options: HostSessionOptions = {
            displayName: displayName.trim() || 'Host',
            roomCode: roomCode.trim() || undefined,
        };
        const res = await onHost(options).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : String(err));
            return null;
        });
        if (res) {
            if (res.roomCode) {
                void electronAPI.clipboard.writeText(res.roomCode);
            }
            setOpen(false);
        }
        setBusy(false);
    };

    const handleJoin = async () => {
        if (busy) {
            return;
        }
        const trimmedCode = roomCode.trim();
        if (!trimmedCode) {
            setError('Enter a room code to join');
            return;
        }
        setBusy(true);
        setError(null);
        const options: JoinSessionOptions = {
            displayName: displayName.trim() || 'Guest',
            roomCode: trimmedCode,
        };
        const res = await onJoin(options).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : String(err));
            return null;
        });
        if (res) {
            setOpen(false);
        }
        setBusy(false);
    };

    const handleCancel = () => {
        if (busy) {
            void onLeave();
            setBusy(false);
        }
        setOpen(false);
    };

    const handleCopyRoom = () => {
        if (!snapshot.roomCode) {
            return;
        }
        void electronAPI.clipboard.writeText(snapshot.roomCode);
        setCopied(true);
        if (copyTimerRef.current) {
            clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
            copyTimerRef.current = null;
            setCopied(false);
        }, 1500);
    };

    if (snapshot.status === 'connected') {
        return (
            <div className="session-controls session-controls--connected">
                {diverged && (
                    <button
                        type="button"
                        className="session-diverged-badge"
                        title="Your live controls differ from the last synced Update. Click to sync all peers."
                        onClick={onSyncUpdate}
                    >
                        <span className="session-diverged-dot" />
                        Local controls ahead
                    </button>
                )}

                <div
                    className="session-pill"
                    title={snapshot.peers
                        .map((p) => `${p.name} (${p.role})`)
                        .join(', ')}
                >
                    <Radio size={12} className="session-live-icon" />
                    <span className="session-role">
                        {snapshot.role === 'host' ? 'Host' : 'Guest'}
                    </span>
                    <button
                        type="button"
                        className="session-code-btn"
                        onClick={handleCopyRoom}
                        title="Copy room code"
                        aria-label={`Copy room code ${snapshot.roomCode ?? ''}`}
                    >
                        <span>{snapshot.roomCode}</span>
                        {copied ? <Check size={11} /> : <Copy size={11} />}
                    </button>
                    <span className="session-peers">
                        {snapshot.peers.map((peer) => (
                            <span
                                key={peer.id}
                                className="session-peer-dot"
                                style={{ backgroundColor: peer.color }}
                                title={`${peer.name} (${peer.role})`}
                            />
                        ))}
                        <span className="session-peer-count">
                            {snapshot.peers.length}
                        </span>
                    </span>
                    <button
                        type="button"
                        className="session-leave-btn"
                        onClick={() => void onLeave()}
                        title="Leave session"
                        aria-label="Leave session"
                    >
                        <LogOut size={12} />
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="session-controls" ref={containerRef}>
            <button
                type="button"
                className="session-trigger-btn"
                aria-expanded={open}
                aria-haspopup="dialog"
                onClick={() => {
                    setError(snapshot.error ?? null);
                    setOpen((prev) => !prev);
                }}
                title="Multiplayer live session"
            >
                <Users size={13} />
                <span>
                    {snapshot.status === 'connecting' ? 'Connecting…' : 'Live'}
                </span>
            </button>

            {open && (
                <div
                    className="session-popover"
                    role="dialog"
                    aria-label="Multiplayer live session"
                >
                    <div className="session-tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={mode === 'host'}
                            className={mode === 'host' ? 'active' : ''}
                            disabled={busy}
                            onClick={() => {
                                setMode('host');
                                setError(null);
                            }}
                        >
                            Host
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={mode === 'join'}
                            className={mode === 'join' ? 'active' : ''}
                            disabled={busy}
                            onClick={() => {
                                setMode('join');
                                setError(null);
                            }}
                        >
                            Join
                        </button>
                    </div>

                    <label className="session-field">
                        <span>Name</span>
                        <input
                            type="text"
                            value={displayName}
                            onChange={(e) => saveName(e.target.value)}
                            placeholder="Your name"
                            disabled={busy}
                        />
                    </label>

                    <label className="session-field">
                        <span>
                            {mode === 'host'
                                ? 'Room code (optional)'
                                : 'Room code'}
                        </span>
                        <input
                            type="text"
                            value={roomCode}
                            onChange={(e) => setRoomCode(e.target.value)}
                            placeholder={
                                mode === 'host'
                                    ? 'Auto-generated if blank'
                                    : 'e.g. reef-tide-a1b2c3d4'
                            }
                            disabled={busy}
                            onKeyDown={(e) => {
                                if (
                                    e.key === 'Enter' &&
                                    !busy &&
                                    (mode === 'join' || hasWorkspace)
                                ) {
                                    void (mode === 'host'
                                        ? handleHost()
                                        : handleJoin());
                                }
                            }}
                        />
                    </label>

                    {mode === 'host' && !hasWorkspace && (
                        <p className="session-hint">
                            Open a workspace folder first to host a session.
                        </p>
                    )}

                    {error && (
                        <p className="session-error" role="alert">
                            {error}
                        </p>
                    )}

                    <div className="session-actions">
                        <button
                            type="button"
                            className="session-secondary"
                            onClick={handleCancel}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="session-primary"
                            disabled={
                                busy || (mode === 'host' && !hasWorkspace)
                            }
                            onClick={() =>
                                void (mode === 'host'
                                    ? handleHost()
                                    : handleJoin())
                            }
                        >
                            {busy
                                ? 'Connecting…'
                                : mode === 'host'
                                  ? 'Start Hosting'
                                  : 'Join Session'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
