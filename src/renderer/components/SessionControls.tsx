import { useEffect, useRef, useState } from 'react';
import {
    Check,
    Copy,
    Dices,
    FlaskConical,
    LogOut,
    Radio,
    ShieldAlert,
    UserCheck,
    X,
} from 'lucide-react';
import {
    adjectives,
    animals,
    uniqueNamesGenerator,
} from 'unique-names-generator';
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
    onUpdateName: (name: string) => Promise<void>;
    onApproveJoin: (requestId: string) => Promise<void>;
    onDenyJoin: (requestId: string) => Promise<void>;
    onSyncUpdate: () => void;
}

const IPC_ERROR_PREFIX_RE =
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;

function formatSessionError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return raw.replace(IPC_ERROR_PREFIX_RE, '');
}

function isCancelledError(err: unknown): boolean {
    return /Session cancelled/.test(formatSessionError(err));
}

const DEFAULT_NAME_KEY = 'shoreline.session.displayName';

function generateDisplayName(): string {
    return uniqueNamesGenerator({
        dictionaries: [adjectives, animals],
        length: 2,
        separator: ' ',
        style: 'capital',
    });
}

function loadDisplayName(): string {
    try {
        const stored = localStorage.getItem(DEFAULT_NAME_KEY)?.trim();
        if (stored) {
            return stored;
        }
        const generated = generateDisplayName();
        localStorage.setItem(DEFAULT_NAME_KEY, generated);
        return generated;
    } catch {
        return generateDisplayName();
    }
}

function ExperimentalBanner() {
    return (
        <div className="session-experimental-banner" role="note">
            <div className="session-experimental-heading">
                <FlaskConical size={15} aria-hidden="true" />
                <span>Experimental</span>
            </div>
            <p className="session-experimental-text">
                Multiplayer live sessions are an early preview. Ableton Link is
                disabled while in a session.
            </p>
            <div className="session-security-note">
                <ShieldAlert size={13} aria-hidden="true" />
                <span>
                    <strong>Only join or host with people you trust.</strong>{' '}
                    Session peers can edit and save files in the host&apos;s
                    workspace, and synced patches execute JavaScript on every
                    participant&apos;s machine.
                </span>
            </div>
        </div>
    );
}

export function SessionControls({
    snapshot,
    diverged,
    hasWorkspace,
    onHost,
    onJoin,
    onLeave,
    onUpdateName,
    onApproveJoin,
    onDenyJoin,
    onSyncUpdate,
}: SessionControlsProps) {
    const [mode, setMode] = useState<'host' | 'join'>('host');
    const [displayName, setDisplayName] = useState(loadDisplayName);
    const [roomCode, setRoomCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [dismissedSnapshotError, setDismissedSnapshotError] = useState<
        string | null
    >(null);
    const [copied, setCopied] = useState(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastCommittedNameRef = useRef(snapshot.selfName || displayName);

    const isBusy = busy || snapshot.status === 'connecting';

    const markCopied = () => {
        setCopied(true);
        if (copyTimerRef.current) {
            clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
            copyTimerRef.current = null;
            setCopied(false);
        }, 1500);
    };

    useEffect(
        () => () => {
            if (copyTimerRef.current) {
                clearTimeout(copyTimerRef.current);
            }
        },
        [],
    );

    const saveName = (name: string) => {
        setDisplayName(name);
        try {
            localStorage.setItem(DEFAULT_NAME_KEY, name);
        } catch {
            // Ignore storage errors in restricted contexts.
        }
    };

    const resolveDisplayName = (): string => {
        const trimmed = displayName.trim();
        if (trimmed) {
            return trimmed;
        }
        const generated = generateDisplayName();
        saveName(generated);
        return generated;
    };

    const handleHost = async () => {
        if (isBusy || !hasWorkspace) {
            return;
        }
        setBusy(true);
        setError(null);
        setDismissedSnapshotError(null);
        const name = resolveDisplayName();
        lastCommittedNameRef.current = name;
        const options: HostSessionOptions = {
            displayName: name,
            roomCode: roomCode.trim() || undefined,
        };
        const res = await onHost(options).catch((err: unknown) => {
            if (!isCancelledError(err)) {
                setError(formatSessionError(err));
            }
            return null;
        });
        if (res?.roomCode) {
            void electronAPI.clipboard.writeText(res.roomCode);
            markCopied();
        }
        setBusy(false);
    };

    const handleJoin = async () => {
        if (isBusy) {
            return;
        }
        const trimmedCode = roomCode.trim();
        if (!trimmedCode) {
            setError('Enter a room code to join');
            return;
        }
        setBusy(true);
        setError(null);
        setDismissedSnapshotError(null);
        const name = resolveDisplayName();
        lastCommittedNameRef.current = name;
        const options: JoinSessionOptions = {
            displayName: name,
            roomCode: trimmedCode,
        };
        await onJoin(options).catch((err: unknown) => {
            if (!isCancelledError(err)) {
                setError(formatSessionError(err));
            }
            return null;
        });
        setBusy(false);
    };

    const handleCancelConnect = () => {
        setError(null);
        void onLeave().finally(() => {
            setBusy(false);
        });
    };

    const handleLeave = async () => {
        if (leaving) {
            return;
        }
        setLeaving(true);
        await onLeave().finally(() => {
            setLeaving(false);
        });
    };

    const commitLiveName = (raw: string) => {
        const trimmed = raw.trim().slice(0, 48);
        const next = trimmed || generateDisplayName();
        saveName(next);
        if (next === lastCommittedNameRef.current) {
            return;
        }
        lastCommittedNameRef.current = next;
        if (snapshot.status === 'connected') {
            void onUpdateName(next);
        }
    };

    const handleCopyRoom = () => {
        if (!snapshot.roomCode) {
            return;
        }
        void electronAPI.clipboard.writeText(snapshot.roomCode);
        markCopied();
    };

    if (snapshot.status === 'connected') {
        const pendingRequests = snapshot.pendingJoinRequests ?? [];
        return (
            <div className="session-panel">
                <ExperimentalBanner />
                <div className="session-panel-body">
                    <div className="session-status-card">
                        <div className="session-status-row">
                            <span className="session-status-badge">
                                <Radio
                                    size={12}
                                    className="session-live-icon"
                                />
                                <span>Live</span>
                            </span>
                            <span className="session-role">
                                {snapshot.role === 'host' ? 'Host' : 'Guest'}
                            </span>
                        </div>

                        <div className="session-room-row">
                            <span className="session-room-label">Room</span>
                            <button
                                type="button"
                                className="session-code-btn"
                                onClick={handleCopyRoom}
                                title="Copy room code"
                                aria-label={`Copy room code ${snapshot.roomCode ?? ''}`}
                            >
                                <span>{snapshot.roomCode}</span>
                                {copied ? (
                                    <Check size={12} />
                                ) : (
                                    <Copy size={12} />
                                )}
                            </button>
                        </div>
                    </div>

                    {snapshot.role === 'host' && pendingRequests.length > 0 && (
                        <div
                            className="session-section session-requests-card"
                            role="region"
                            aria-label="Join requests"
                        >
                            <div className="session-section-header">
                                <span className="session-requests-title">
                                    Waiting to join
                                </span>
                                <span className="session-requests-count">
                                    {pendingRequests.length}
                                </span>
                            </div>
                            <ul className="session-peer-list">
                                {pendingRequests.map((req) => (
                                    <li
                                        key={req.id}
                                        className="session-request-row"
                                    >
                                        <span className="session-peer-name">
                                            {req.name}
                                        </span>
                                        <div className="session-request-actions">
                                            <button
                                                type="button"
                                                className="session-admit-btn"
                                                onClick={() =>
                                                    void onApproveJoin(req.id)
                                                }
                                            >
                                                <UserCheck size={12} />
                                                <span>Admit</span>
                                            </button>
                                            <button
                                                type="button"
                                                className="session-decline-btn"
                                                title="Decline join request"
                                                aria-label={`Decline ${req.name}`}
                                                onClick={() =>
                                                    void onDenyJoin(req.id)
                                                }
                                            >
                                                <X size={12} />
                                            </button>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {diverged && (
                        <button
                            type="button"
                            className="session-diverged-banner"
                            title="Your live controls differ from the last synced Update. Click to sync all peers."
                            onClick={onSyncUpdate}
                        >
                            <span className="session-diverged-dot" />
                            <span>Local controls ahead — Sync all</span>
                        </button>
                    )}

                    <label className="session-field">
                        <span>Your name</span>
                        <div className="session-name-row">
                            <input
                                type="text"
                                maxLength={48}
                                value={displayName}
                                onChange={(e) => saveName(e.target.value)}
                                onBlur={(e) => commitLiveName(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        commitLiveName(displayName);
                                        e.currentTarget.blur();
                                    }
                                }}
                                placeholder="Your name"
                            />
                            <button
                                type="button"
                                className="session-reroll-btn"
                                title="Generate random name"
                                aria-label="Generate random name"
                                onClick={() =>
                                    commitLiveName(generateDisplayName())
                                }
                            >
                                <Dices size={14} />
                            </button>
                        </div>
                    </label>

                    <div className="session-section">
                        <div className="session-section-header">
                            <span>Participants</span>
                            <span className="session-peer-count">
                                {snapshot.peers.length}
                            </span>
                        </div>
                        <ul className="session-peer-list">
                            {snapshot.peers.map((peer) => {
                                const isSelf = peer.id === snapshot.selfId;
                                return (
                                    <li
                                        key={peer.id}
                                        className="session-peer-row"
                                    >
                                        <span
                                            className="session-peer-dot"
                                            style={{
                                                backgroundColor: peer.color,
                                            }}
                                        />
                                        <div className="session-peer-info">
                                            <span className="session-peer-name">
                                                {peer.name}
                                                {isSelf && (
                                                    <span className="session-peer-self">
                                                        {' '}
                                                        (you)
                                                    </span>
                                                )}
                                            </span>
                                            {peer.activeFile && (
                                                <span className="session-peer-file">
                                                    {peer.activeFile}
                                                </span>
                                            )}
                                        </div>
                                        <span className="session-peer-role">
                                            {peer.role === 'host'
                                                ? 'Host'
                                                : 'Guest'}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>

                    <div className="session-footer">
                        <button
                            type="button"
                            className="session-leave-btn"
                            disabled={leaving}
                            onClick={() => void handleLeave()}
                        >
                            <LogOut size={13} />
                            <span>
                                {leaving ? 'Leaving…' : 'Leave Session'}
                            </span>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const visibleSnapshotError =
        snapshot.error && snapshot.error !== dismissedSnapshotError
            ? snapshot.error
            : null;
    const displayError = error ?? visibleSnapshotError;

    return (
        <div className="session-panel">
            <ExperimentalBanner />
            <div className="session-panel-body">
                <div className="session-tabs" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'host'}
                        className={mode === 'host' ? 'active' : ''}
                        disabled={isBusy}
                        onClick={() => {
                            setMode('host');
                            setError(null);
                            if (snapshot.error) {
                                setDismissedSnapshotError(snapshot.error);
                            }
                        }}
                    >
                        Host
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'join'}
                        className={mode === 'join' ? 'active' : ''}
                        disabled={isBusy}
                        onClick={() => {
                            setMode('join');
                            setError(null);
                            if (snapshot.error) {
                                setDismissedSnapshotError(snapshot.error);
                            }
                        }}
                    >
                        Join
                    </button>
                </div>

                <label className="session-field">
                    <span>Name</span>
                    <div className="session-name-row">
                        <input
                            type="text"
                            maxLength={48}
                            value={displayName}
                            onChange={(e) => saveName(e.target.value)}
                            placeholder="Your name"
                            disabled={isBusy}
                        />
                        <button
                            type="button"
                            className="session-reroll-btn"
                            title="Generate random name"
                            aria-label="Generate random name"
                            disabled={isBusy}
                            onClick={() => saveName(generateDisplayName())}
                        >
                            <Dices size={14} />
                        </button>
                    </div>
                </label>

                <label className="session-field">
                    <span>
                        {mode === 'host' ? 'Room code (optional)' : 'Room code'}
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
                        disabled={isBusy}
                        onKeyDown={(e) => {
                            if (
                                e.key === 'Enter' &&
                                !isBusy &&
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

                {snapshot.status === 'connecting' &&
                    snapshot.awaitingApproval && (
                        <p className="session-approval-status" role="status">
                            Waiting for {snapshot.hostName ?? 'the host'} to let
                            you in…
                        </p>
                    )}

                {displayError && (
                    <p className="session-error" role="alert">
                        {displayError}
                    </p>
                )}

                <div className="session-actions">
                    {isBusy && (
                        <button
                            type="button"
                            className="session-secondary"
                            onClick={handleCancelConnect}
                        >
                            Cancel
                        </button>
                    )}
                    <button
                        type="button"
                        className="session-primary"
                        disabled={isBusy || (mode === 'host' && !hasWorkspace)}
                        onClick={() =>
                            void (mode === 'host' ? handleHost() : handleJoin())
                        }
                    >
                        {isBusy
                            ? mode === 'host'
                                ? 'Creating session…'
                                : snapshot.awaitingApproval
                                  ? 'Waiting for host…'
                                  : 'Connecting…'
                            : mode === 'host'
                              ? 'Start Hosting'
                              : 'Join Session'}
                    </button>
                </div>
            </div>
        </div>
    );
}
