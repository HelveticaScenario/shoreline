/** Per-peer download progress during a pre-playback asset sync barrier. */
export interface SessionPeerAssetProgress {
    peerId: string;
    name: string;
    bytesDone: number;
    bytesTotal: number;
    done: boolean;
    error?: string;
}

/** Live progress while the Host waits for all peers to cache assets before starting playback. */
export interface SessionAssetSyncState {
    syncId: string;
    assetCount: number;
    bytesDone: number;
    bytesTotal: number;
    peers: SessionPeerAssetProgress[];
    /** Set on what a guest fetches by itself, for a patch others already play. */
    isOwnDownload?: true;
}
