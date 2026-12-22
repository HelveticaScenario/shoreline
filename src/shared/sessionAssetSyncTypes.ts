/**
 * One peer's download. A reported peer that has every byte but is not `done` is still
 * preparing the patch.
 */
export interface SessionPeerAssetProgress {
    peerId: string;
    name: string;
    bytesDone: number;
    bytesTotal: number;
    /** False until the host first hears from the peer; its byte counts mean nothing yet. */
    reported: boolean;
    done: boolean;
    error?: string;
}

/** Live progress while the Host waits for all peers to cache assets before starting playback. */
export interface SessionAssetSyncState {
    syncId: string;
    peers: SessionPeerAssetProgress[];
}
