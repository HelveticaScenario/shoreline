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
    bufferPath: string;
    assetCount: number;
    bytesDone: number;
    bytesTotal: number;
    peers: SessionPeerAssetProgress[];
}
