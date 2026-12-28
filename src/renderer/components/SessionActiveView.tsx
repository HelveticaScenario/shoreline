import { Check, Copy, Dices, LogOut, Radio, UserCheck, X } from 'lucide-react';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import { tokens } from '../design/tokens';
import { Button, Callout, IconButton, TextInput } from './ui';
import './SessionActiveView.css';

interface SessionActiveViewProps {
    snapshot: SessionSnapshot;
    displayName: string;
    copied: boolean;
    leaving: boolean;
    onCopyRoom: () => void;
    onNameChange: (name: string) => void;
    onCommitName: (name: string) => void;
    onRerollName: () => void;
    onApproveJoin: (requestId: string) => Promise<void>;
    onDenyJoin: (requestId: string) => Promise<void>;
    onLeave: () => void;
}

export function SessionActiveView({
    snapshot,
    displayName,
    copied,
    leaving,
    onCopyRoom,
    onNameChange,
    onCommitName,
    onRerollName,
    onApproveJoin,
    onDenyJoin,
    onLeave,
}: SessionActiveViewProps) {
    const pendingRequests = snapshot.pendingJoinRequests ?? [];

    return (
        <div className="session-panel-body">
            <div className="session-status-card">
                <div className="session-status-row">
                    <span className="session-status-badge">
                        <Radio size={12} className="session-live-icon" />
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
                        onClick={onCopyRoom}
                        title="Copy room code"
                        aria-label={`Copy room code ${snapshot.roomCode ?? ''}`}
                    >
                        <span>{snapshot.roomCode}</span>
                        {copied ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                </div>
                {snapshot.roomAnnounce === 'announcing' && (
                    <p className="session-room-announce" role="status">
                        Opening the room to guests. You can share the code
                        already.
                    </p>
                )}
            </div>

            {snapshot.roomAnnounce === 'failed' && (
                <Callout tone="warning" role="alert">
                    Guests can&apos;t find this session yet, because Shoreline
                    could not reach the network. Check your internet connection.
                    Shoreline keeps trying.
                </Callout>
            )}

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
                            <li key={req.id} className="session-request-row">
                                <span className="session-peer-name">
                                    {req.name}
                                </span>
                                <div className="session-request-actions">
                                    <Button
                                        size="xs"
                                        variant="primary"
                                        onClick={() =>
                                            void onApproveJoin(req.id).catch(
                                                () => {},
                                            )
                                        }
                                    >
                                        <UserCheck size={12} />
                                        <span>Admit</span>
                                    </Button>
                                    <IconButton
                                        tone="danger"
                                        title="Decline join request"
                                        aria-label={`Decline ${req.name}`}
                                        onClick={() =>
                                            void onDenyJoin(req.id).catch(
                                                () => {},
                                            )
                                        }
                                    >
                                        <X size={12} />
                                    </IconButton>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <label className="session-field">
                <span>Your name</span>
                <div className="session-name-row">
                    <TextInput
                        type="text"
                        maxLength={48}
                        value={displayName}
                        onChange={(e) => onNameChange(e.target.value)}
                        onBlur={(e) => onCommitName(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.currentTarget.blur();
                            }
                        }}
                        placeholder="Your name"
                    />
                    <IconButton
                        tone="bordered"
                        title="Generate random name"
                        aria-label="Generate random name"
                        onClick={onRerollName}
                    >
                        <Dices size={14} />
                    </IconButton>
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
                            <li key={peer.id} className="session-peer-row">
                                <span
                                    className="session-peer-dot"
                                    style={{
                                        backgroundColor: isSelf
                                            ? tokens.color.session.accent
                                            : peer.color,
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
                                    {peer.role === 'host' ? 'Host' : 'Guest'}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            </div>

            <div className="session-footer">
                <Button
                    variant="danger"
                    size="sm"
                    fullWidth
                    disabled={leaving}
                    onClick={onLeave}
                >
                    <LogOut size={13} />
                    <span>{leaving ? 'Leaving…' : 'Leave Session'}</span>
                </Button>
            </div>
        </div>
    );
}
