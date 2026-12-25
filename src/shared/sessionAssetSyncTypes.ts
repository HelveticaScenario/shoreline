/**
 * One peer's download. A reported peer that has every byte but is not `done` is still
 * preparing the patch.
 */
export interface SessionPeerAssetProgress {
    peerId: string;
    bytesDone: number;
    bytesTotal: number;
    /** False until the host first hears from the peer; its byte counts mean nothing yet. */
    reported: boolean;
    done: boolean;
    error?: string;
}

/**
 * Everyone's downloads while an update waits for them and, on a guest, what it is
 * fetching for itself.
 */
export interface SessionAssetSyncState {
    peers: SessionPeerAssetProgress[];
}
