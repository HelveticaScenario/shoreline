import { useSyncExternalStore } from 'react';
import { Check, Copy, Dices, LogOut, Radio, UserCheck, X } from 'lucide-react';
import {
    getSessionBridgeState,
    setFocusOwnedSlots,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import './SessionActiveView.css';

interface SessionActiveViewProps {
    snapshot: SessionSnapshot;
    diverged: boolean;
    displayName: string;
    copied: boolean;
    leaving: boolean;
    onCopyRoom: () => void;
    onNameChange: (name: string) => void;
    onCommitName: (name: string) => void;
    onRerollName: () => void;
    onApproveJoin: (requestId: string) => Promise<void>;
    onDenyJoin: (requestId: string) => Promise<void>;
    onSyncUpdate: () => void;
    onLeave: () => void;
}

export function SessionActiveView({
    snapshot,
    diverged,
    displayName,
    copied,
    leaving,
    onCopyRoom,
    onNameChange,
    onCommitName,
    onRerollName,
    onApproveJoin,
    onDenyJoin,
    onSyncUpdate,
    onLeave,
}: SessionActiveViewProps) {
    const pendingRequests = snapshot.pendingJoinRequests ?? [];
    const { focusOwnedSlots } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );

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
                            <li key={req.id} className="session-request-row">
                                <span className="session-peer-name">
                                    {req.name}
                                </span>
                                <div className="session-request-actions">
                                    <button
                                        type="button"
                                        className="session-admit-btn"
                                        onClick={() =>
                                            void onApproveJoin(req.id).catch(
                                                () => {},
                                            )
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
                                            void onDenyJoin(req.id).catch(
                                                () => {},
                                            )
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
                        onChange={(e) => onNameChange(e.target.value)}
                        onBlur={(e) => onCommitName(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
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
                        onClick={onRerollName}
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
                            <li key={peer.id} className="session-peer-row">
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
                                    {peer.role === 'host' ? 'Host' : 'Guest'}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            </div>

            <div className="session-footer">
                <button
                    type="button"
                    className={`session-focus-btn${focusOwnedSlots ? ' is-active' : ''}`}
                    aria-pressed={focusOwnedSlots}
                    onClick={() => setFocusOwnedSlots(!focusOwnedSlots)}
                >
                    <span>
                        {focusOwnedSlots
                            ? 'Showing My Tracks'
                            : 'Focus My Tracks'}
                    </span>
                </button>
                <button
                    type="button"
                    className="session-leave-btn"
                    disabled={leaving}
                    onClick={onLeave}
                >
                    <LogOut size={13} />
                    <span>{leaving ? 'Leaving…' : 'Leave Session'}</span>
                </button>
            </div>
        </div>
    );
}
