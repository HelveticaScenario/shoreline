import { useSyncExternalStore } from 'react';
import {
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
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

/**
 * Shown across all session peers while starting a patch from stopped is held
 * until every guest finishes caching the patch's referenced assets.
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

    const pct =
        sync.bytesTotal > 0
            ? Math.min(
                  100,
                  Math.round((sync.bytesDone / sync.bytesTotal) * 100),
              )
            : 100;
    const errored = sync.peers.find((p) => p.error);
    const waiting = sync.peers.filter((p) => !p.done);
    const waitingLabel = errored
        ? `${errored.name}: ${errored.error}`
        : waiting.length === 1
          ? `Waiting on ${waiting[0].name}`
          : waiting.length > 1
            ? `Waiting on ${waiting.length} peers`
            : 'Applying patch…';

    const assetLabel = `${sync.assetCount} asset${sync.assetCount === 1 ? '' : 's'}`;

    return (
        <div
            className="session-asset-sync-banner"
            role="status"
            aria-live="polite"
        >
            <div className="session-asset-sync-main">
                <span className="session-asset-sync-label">
                    Syncing {assetLabel} — {pct}%
                </span>
                <span className="session-asset-sync-detail">
                    {formatBytes(sync.bytesDone)} /{' '}
                    {formatBytes(sync.bytesTotal)} · {waitingLabel}
                </span>
                <div
                    className="session-asset-sync-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                >
                    <div
                        className="session-asset-sync-fill"
                        style={{ width: `${pct}%` }}
                    />
                </div>
            </div>
            {/* Without it, this guest alone would not hear what everyone plays. */}
            {!sync.isOwnDownload && (
                <button
                    type="button"
                    className="session-asset-sync-cancel"
                    onClick={onCancel}
                >
                    Cancel
                </button>
            )}
        </div>
    );
}
