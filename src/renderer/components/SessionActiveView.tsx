import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Check, Copy, Dices, LogOut, Radio, UserCheck, X } from 'lucide-react';
import {
    belongsToSlot,
    buildPatchDocumentTree,
    formatFacetLabel,
    parseFacetId,
    parseShoreline,
} from '@shoreline/lang';
import electronAPI from '../electronAPI';
import {
    getSessionBridgeState,
    setFocusOwnedSlots,
    subscribeSessionBridge,
    toSessionBufferPath,
} from '../session/sessionBridge';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import { listClaimableSlots } from './monaco/slotFoldingController';
import './SessionActiveView.css';

interface SessionActiveViewProps {
    snapshot: SessionSnapshot;
    diverged: boolean;
    activeBufferId?: string | null;
    activeCode?: string;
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
    activeBufferId,
    activeCode,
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

    const activeRelPath = activeBufferId
        ? toSessionBufferPath(activeBufferId)
        : null;
    const bufferClaims = activeRelPath
        ? snapshot.claims?.[activeRelPath]
        : undefined;
    const [debouncedCode, setDebouncedCode] = useState(activeCode);
    useEffect(() => {
        const timer = setTimeout(() => setDebouncedCode(activeCode), 120);
        return () => clearTimeout(timer);
    }, [activeCode]);

    const trackSlots = useMemo(() => {
        if (!activeRelPath) {
            return [];
        }
        const liveSlots = debouncedCode
            ? listClaimableSlots(
                  buildPatchDocumentTree(
                      parseShoreline(debouncedCode, {
                          cache: false,
                          recover: true,
                      }),
                  ),
              )
            : [];
        if (!bufferClaims) {
            return liveSlots;
        }
        const seen = new Set(liveSlots.map((s) => s.id));
        const deletedSlots = [];
        for (const rec of Object.values(bufferClaims)) {
            const { facetKey, slotId } = parseFacetId(rec.slotId);
            if (facetKey === 'delete' && !seen.has(slotId)) {
                seen.add(slotId);
                deletedSlots.push({
                    id: slotId,
                    kind: 'track' as const,
                    name: slotId.replace(/^[a-z]+:/, ''),
                });
            }
        }
        return deletedSlots.length > 0
            ? [...liveSlots, ...deletedSlots]
            : liveSlots;
    }, [activeRelPath, debouncedCode, bufferClaims]);

    const peerById = useMemo(
        () => new Map(snapshot.peers.map((p) => [p.id, p])),
        [snapshot.peers],
    );
    const ownedTrackIds = useMemo(() => {
        if (!bufferClaims || !snapshot.selfId) {
            return [];
        }
        return Object.values(bufferClaims)
            .filter((rec) => rec.peerId === snapshot.selfId)
            .map((rec) => rec.slotId);
    }, [bufferClaims, snapshot.selfId]);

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

            {activeRelPath && trackSlots.length > 0 && (
                <div className="session-section">
                    <div className="session-section-header">
                        <span>Tracks &amp; Bindings</span>
                        {ownedTrackIds.length > 0 && (
                            <button
                                type="button"
                                className="session-release-all-btn"
                                onClick={() => {
                                    for (const slotId of ownedTrackIds) {
                                        void electronAPI.session
                                            .releaseSlot(activeRelPath, slotId)
                                            .catch(() => {});
                                    }
                                }}
                            >
                                Release all
                            </button>
                        )}
                    </div>
                    <ul className="session-track-list">
                        {trackSlots.map((slot) => {
                            const claim = bufferClaims?.[slot.id];
                            const subClaims = bufferClaims
                                ? Object.values(bufferClaims).filter(
                                      (rec) =>
                                          rec.slotId !== slot.id &&
                                          belongsToSlot(rec.slotId, slot.id),
                                  )
                                : [];
                            const owner = claim
                                ? peerById.get(claim.peerId)
                                : undefined;
                            const isSelf =
                                claim !== undefined &&
                                claim.peerId === snapshot.selfId;
                            const hasOtherSubClaims = subClaims.some(
                                (rec) => rec.peerId !== snapshot.selfId,
                            );
                            const canTake =
                                !isSelf &&
                                (owner !== undefined || hasOtherSubClaims);
                            return (
                                <li
                                    key={slot.id}
                                    className="session-track-group"
                                >
                                    <div className="session-track-row">
                                        <span
                                            className={`session-peer-dot${owner ? '' : ' is-unclaimed'}`}
                                            style={
                                                owner
                                                    ? {
                                                          backgroundColor:
                                                              owner.color,
                                                      }
                                                    : undefined
                                            }
                                        />
                                        <div className="session-track-info">
                                            <span className="session-track-name">
                                                {slot.name}
                                            </span>
                                            <span className="session-track-owner">
                                                {isSelf
                                                    ? 'You'
                                                    : owner
                                                      ? owner.name
                                                      : subClaims.length > 0
                                                        ? `${subClaims.length} active edit${subClaims.length === 1 ? '' : 's'}`
                                                        : 'Unclaimed'}
                                            </span>
                                        </div>
                                        {isSelf ? (
                                            <button
                                                type="button"
                                                className="session-track-action-btn is-release"
                                                onClick={() =>
                                                    void electronAPI.session
                                                        .releaseSlot(
                                                            activeRelPath,
                                                            slot.id,
                                                        )
                                                        .catch(() => {})
                                                }
                                            >
                                                Release
                                            </button>
                                        ) : canTake ? (
                                            <button
                                                type="button"
                                                className="session-track-action-btn"
                                                title={
                                                    owner
                                                        ? `Take over from ${owner.name}`
                                                        : `Take over ${slot.name}`
                                                }
                                                onClick={() =>
                                                    void electronAPI.session
                                                        .claimSlot(
                                                            activeRelPath,
                                                            slot.id,
                                                            'explicit',
                                                            true,
                                                        )
                                                        .catch(() => {})
                                                }
                                            >
                                                Take
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                className="session-track-action-btn"
                                                onClick={() =>
                                                    void electronAPI.session
                                                        .claimSlot(
                                                            activeRelPath,
                                                            slot.id,
                                                            'explicit',
                                                        )
                                                        .catch(() => {})
                                                }
                                            >
                                                Claim
                                            </button>
                                        )}
                                    </div>
                                    {subClaims.length > 0 && (
                                        <ul className="session-facet-list">
                                            {subClaims.map((sub) => {
                                                const subOwner = peerById.get(
                                                    sub.peerId,
                                                );
                                                const subIsSelf =
                                                    sub.peerId ===
                                                    snapshot.selfId;
                                                const { facetKey } =
                                                    parseFacetId(sub.slotId);
                                                const facetLabel =
                                                    formatFacetLabel(facetKey);
                                                return (
                                                    <li
                                                        key={sub.slotId}
                                                        className="session-facet-row"
                                                    >
                                                        <span
                                                            className="session-peer-dot"
                                                            style={
                                                                subOwner
                                                                    ? {
                                                                          backgroundColor:
                                                                              subOwner.color,
                                                                      }
                                                                    : undefined
                                                            }
                                                        />
                                                        <span className="session-facet-name">
                                                            {facetLabel}
                                                        </span>
                                                        <span className="session-facet-owner">
                                                            {subIsSelf
                                                                ? 'You'
                                                                : (subOwner?.name ??
                                                                  'Peer')}
                                                        </span>
                                                        {subIsSelf ? (
                                                            <button
                                                                type="button"
                                                                className="session-track-action-btn is-release"
                                                                onClick={() =>
                                                                    void electronAPI.session
                                                                        .releaseSlot(
                                                                            activeRelPath,
                                                                            sub.slotId,
                                                                        )
                                                                        .catch(
                                                                            () => {},
                                                                        )
                                                                }
                                                            >
                                                                Release
                                                            </button>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                className="session-track-action-btn"
                                                                onClick={() =>
                                                                    void electronAPI.session
                                                                        .claimSlot(
                                                                            activeRelPath,
                                                                            sub.slotId,
                                                                            'explicit',
                                                                            true,
                                                                        )
                                                                        .catch(
                                                                            () => {},
                                                                        )
                                                                }
                                                            >
                                                                Take
                                                            </button>
                                                        )}
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}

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
