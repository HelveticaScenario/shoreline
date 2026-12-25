import { useEffect, useRef, useState } from 'react';
import { Dices } from 'lucide-react';
import type {
    HostSessionOptions,
    JoinSessionOptions,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import { Button, Callout, IconButton, SegmentedControl, TextInput } from './ui';
import { SessionActiveView } from './SessionActiveView';
import {
    ExperimentalBanner,
    generateDisplayName,
    loadDisplayName,
    persistDisplayName,
} from './SessionBanner';
import './SessionControls.css';

interface SessionControlsProps {
    snapshot: SessionSnapshot;
    hasWorkspace: boolean;
    onHost: (options: HostSessionOptions) => Promise<SessionSnapshot>;
    onJoin: (options: JoinSessionOptions) => Promise<SessionSnapshot | null>;
    onLeave: () => Promise<void>;
    onUpdateName: (name: string) => Promise<void>;
    onApproveJoin: (requestId: string) => Promise<void>;
    onDenyJoin: (requestId: string) => Promise<void>;
}

const messageOf = (err: unknown): string =>
    err instanceof Error ? err.message : String(err);

function isCancelledError(err: unknown): boolean {
    return /Session cancelled/.test(messageOf(err));
}

export function SessionControls({
    snapshot,
    hasWorkspace,
    onHost,
    onJoin,
    onLeave,
    onUpdateName,
    onApproveJoin,
    onDenyJoin,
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
        persistDisplayName(name);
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
                setError(messageOf(err));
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
                setError(messageOf(err));
            }
            return null;
        });
        setBusy(false);
    };

    const handleCancelConnect = () => {
        setError(null);
        void onLeave()
            .catch(() => {})
            .finally(() => {
                setBusy(false);
            });
    };

    const handleLeave = async () => {
        if (leaving) {
            return;
        }
        setLeaving(true);
        await onLeave()
            .catch(() => {})
            .finally(() => {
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
            void onUpdateName(next).catch(() => {});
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
        return (
            <div className="session-panel">
                <ExperimentalBanner />
                <SessionActiveView
                    snapshot={snapshot}
                    displayName={displayName}
                    copied={copied}
                    leaving={leaving}
                    onCopyRoom={handleCopyRoom}
                    onNameChange={saveName}
                    onCommitName={commitLiveName}
                    onRerollName={() => commitLiveName(generateDisplayName())}
                    onApproveJoin={onApproveJoin}
                    onDenyJoin={onDenyJoin}
                    onLeave={() => void handleLeave()}
                />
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
                <SegmentedControl
                    fullWidth
                    ariaLabel="Session mode"
                    disabled={isBusy}
                    value={mode}
                    options={[
                        { label: 'Host', value: 'host' },
                        { label: 'Join', value: 'join' },
                    ]}
                    onChange={(next) => {
                        setMode(next);
                        setError(null);
                        if (snapshot.error) {
                            setDismissedSnapshotError(snapshot.error);
                        }
                    }}
                />

                <label className="session-field">
                    <span>Name</span>
                    <div className="session-name-row">
                        <TextInput
                            type="text"
                            maxLength={48}
                            value={displayName}
                            onChange={(e) => saveName(e.target.value)}
                            placeholder="Your name"
                            disabled={isBusy}
                        />
                        <IconButton
                            tone="bordered"
                            title="Generate random name"
                            aria-label="Generate random name"
                            disabled={isBusy}
                            onClick={() => saveName(generateDisplayName())}
                        >
                            <Dices size={14} />
                        </IconButton>
                    </div>
                </label>

                <label className="session-field">
                    <span>
                        {mode === 'host' ? 'Room code (optional)' : 'Room code'}
                    </span>
                    <TextInput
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
                        <Callout
                            tone="info"
                            className="session-approval-status"
                            role="status"
                        >
                            Waiting for {snapshot.hostName ?? 'the host'} to let
                            you in…
                        </Callout>
                    )}

                {displayError && (
                    <p className="session-error" role="alert">
                        {displayError}
                    </p>
                )}

                <div className="session-actions">
                    {isBusy && (
                        <Button size="sm" onClick={handleCancelConnect}>
                            Cancel
                        </Button>
                    )}
                    <Button
                        variant="primary"
                        size="sm"
                        className="session-primary-action"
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
                    </Button>
                </div>
            </div>
        </div>
    );
}
