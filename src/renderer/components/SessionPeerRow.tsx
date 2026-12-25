import { useSyncExternalStore } from 'react';
import { Eye } from 'lucide-react';
import type { SessionPeer } from '../../shared/sessionTypes';
import {
    followPeer,
    jumpToPeer,
    releasePeer,
    useFollowedPeerId,
} from '../session/peerFollow';
import {
    getSessionCursors,
    subscribeSessionCursors,
} from '../session/sessionBridge';
import { IconButton } from './ui';
import './SessionPeerRow.css';

/** One participant: clicking another person's row jumps to their cursor. */
export function SessionPeerRow({
    peer,
    isSelf,
}: {
    peer: SessionPeer;
    isSelf: boolean;
}) {
    const hasCursor = useSyncExternalStore(subscribeSessionCursors, () =>
        getSessionCursors().has(peer.id),
    );
    const isFollowed = useFollowedPeerId() === peer.id;

    const details = (
        <>
            <span
                className="session-peer-dot"
                style={{ backgroundColor: peer.color }}
            />
            <span className="session-peer-info">
                <span className="session-peer-name">
                    {peer.name}
                    {isSelf && (
                        <span className="session-peer-self"> (you)</span>
                    )}
                </span>
                {peer.activeFile && (
                    <span className="session-peer-file">{peer.activeFile}</span>
                )}
            </span>
            <span className="session-peer-role">
                {peer.role === 'host' ? 'Host' : 'Guest'}
            </span>
        </>
    );

    if (isSelf) {
        return <li className="session-peer-row">{details}</li>;
    }
    return (
        <li className="session-peer-row">
            <button
                type="button"
                className="session-peer-jump"
                disabled={!hasCursor}
                title={
                    hasCursor
                        ? `Go to ${peer.name}'s cursor`
                        : `${peer.name} has no shared file open`
                }
                onClick={() => jumpToPeer(peer.id)}
            >
                {details}
            </button>
            <IconButton
                className="session-peer-follow"
                style={isFollowed ? { color: peer.color } : undefined}
                aria-label={`Follow ${peer.name}`}
                aria-pressed={isFollowed}
                title={
                    isFollowed
                        ? `Stop following ${peer.name}`
                        : `Follow ${peer.name}'s cursor`
                }
                onClick={() =>
                    isFollowed ? releasePeer() : followPeer(peer.id)
                }
            >
                <Eye size={14} />
            </IconButton>
        </li>
    );
}
