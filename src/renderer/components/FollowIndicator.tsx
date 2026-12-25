import { Eye } from 'lucide-react';
import type { SessionPeer } from '../../shared/sessionTypes';
import { releasePeer, useFollowedPeerId } from '../session/peerFollow';
import { Button } from './ui';
import './FollowIndicator.css';

/** Names the followed peer at the foot of the editor, clear of the
 *  find box and the performance preview; clicking it stops following. */
export function FollowIndicator({ peers }: { peers: readonly SessionPeer[] }) {
    const followedId = useFollowedPeerId();
    const peer = peers.find((p) => p.id === followedId);
    if (!peer) {
        return null;
    }
    return (
        <Button
            variant="primary"
            size="xs"
            className="follow-indicator"
            style={{ backgroundColor: peer.color, borderColor: peer.color }}
            title={`Stop following ${peer.name}`}
            onClick={releasePeer}
        >
            <Eye size={12} />
            <span className="follow-indicator-name">Following {peer.name}</span>
        </Button>
    );
}
