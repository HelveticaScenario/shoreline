import { useSyncExternalStore } from 'react';
import type { SessionPeerAssetProgress } from '../../shared/sessionTypes';
import {
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import { Banner, Button } from './ui';
import './SessionAssetSyncBanner.css';

interface SessionAssetSyncBannerProps {
    onCancel: () => void;
}

function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024 * 1024) {
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
    if (bytes >= 1024 * 1024) {
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    if (bytes >= 1024) {
        return `${Math.round(bytes / 1024)} KB`;
    }
    return `${bytes} B`;
}

interface PeerStatus {
    kind: 'waiting' | 'downloading' | 'preparing' | 'ready' | 'error';
    pct: number;
    text: string;
}

function peerStatus(progress: SessionPeerAssetProgress): PeerStatus {
    const { bytesDone, bytesTotal, done, error, reported } = progress;
    if (!reported) {
        return { kind: 'waiting', pct: 0, text: 'Waiting…' };
    }
    // Short of 100 until every byte is in, when the state changes too.
    const pct =
        bytesDone < bytesTotal
            ? Math.floor((bytesDone / bytesTotal) * 100)
            : 100;
    if (error) {
        return { kind: 'error', pct, text: error };
    }
    if (done) {
        return { kind: 'ready', pct, text: 'Ready' };
    }
    if (pct === 100) {
        return { kind: 'preparing', pct, text: 'Getting ready…' };
    }
    return {
        kind: 'downloading',
        pct,
        text: `${pct}% · ${formatBytes(bytesDone)} / ${formatBytes(bytesTotal)}`,
    };
}

function PeerRow({
    color,
    name,
    progress,
}: {
    color: string | undefined;
    name: string | undefined;
    progress: SessionPeerAssetProgress;
}) {
    const { kind, pct, text } = peerStatus(progress);
    return (
        <li className={`session-asset-sync-peer ${kind}`}>
            <span className="session-asset-sync-name" title={name}>
                {name}
            </span>
            {!progress.error && (
                <div
                    className="session-asset-sync-track"
                    role="progressbar"
                    aria-label={name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                    aria-valuetext={text}
                >
                    <div
                        className="session-asset-sync-fill"
                        style={{ backgroundColor: color, width: `${pct}%` }}
                    />
                </div>
            )}
            <span className="session-asset-sync-state" title={progress.error}>
                {text}
            </span>
        </li>
    );
}

/**
 * Shows each person's own download side by side, while an update waits for
 * everyone or while this guest fetches files for itself.
 */
export function SessionAssetSyncBanner({
    onCancel,
}: SessionAssetSyncBannerProps) {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const sync = snapshot.status === 'connected' ? snapshot.assetSync : null;
    if (!sync) {
        return null;
    }

    const peerById = new Map(snapshot.peers.map((p) => [p.id, p]));
    const ready = sync.peers.filter((p) => p.done && !p.error).length;

    return (
        <Banner
            tone="info"
            actions={
                <Button size="sm" onClick={onCancel}>
                    Cancel
                </Button>
            }
        >
            <div className="session-asset-sync-main">
                <div className="session-asset-sync-summary" role="status">
                    <span className="session-asset-sync-label">
                        Syncing files
                    </span>
                    {sync.peers.length > 1 && (
                        <span className="session-asset-sync-count">
                            {ready} of {sync.peers.length} ready
                        </span>
                    )}
                </div>
                <ul className="session-asset-sync-peers">
                    {sync.peers.map((progress) => {
                        const { peerId } = progress;
                        const peer = peerById.get(peerId);
                        return (
                            <PeerRow
                                key={peerId}
                                color={peer?.color}
                                name={
                                    peerId === snapshot.selfId
                                        ? 'You'
                                        : peer?.name
                                }
                                progress={progress}
                            />
                        );
                    })}
                </ul>
            </div>
        </Banner>
    );
}
