import type {
    AssetManifestEntry,
    SessionAssetSyncState,
} from '../../shared/sessionTypes';
import {
    type AssetBarrierResult,
    type AssetProgressUpdate,
    HostAssetBarrier,
} from './hostAssetBarrier';
import type { ConnectedGuest } from './hostPeers';

/** Guests downloading the assets of one update. */
export interface AssetFetch {
    /** Settles once every guest has them, one fails, or it is cancelled. */
    readonly result: Promise<AssetBarrierResult>;
    /** Tells the guests to stop, but for what another fetch still needs. */
    cancel: () => void;
}

/**
 * The downloads that updates wait for before their turn, so that a big file
 * holds up only the update that brings it in. Several can run at once; the
 * oldest is the one shown.
 */
export class HostAssetFetches {
    private readonly running = new Map<AssetFetch, HostAssetBarrier>();

    constructor(private readonly onShownChanged: () => void) {}

    /**
     * The guests that are not known to have all of `entries`. Those that
     * `asked` names already had their chance to download them.
     */
    lacking(
        entries: readonly AssetManifestEntry[],
        guests: ReadonlyMap<string, ConnectedGuest>,
        asked: ReadonlySet<string>,
    ): Map<string, ConnectedGuest> {
        return new Map(
            [...guests].filter(([peerId, { heldAssets }]) =>
                entries.some(
                    ({ sha256 }) =>
                        !heldAssets.has(sha256) &&
                        !asked.has(askedKey(peerId, sha256)),
                ),
            ),
        );
    }

    /** Has `guests` download `entries`, and notes that in `asked`. */
    start(
        entries: readonly AssetManifestEntry[],
        guests: ReadonlyMap<string, ConnectedGuest>,
        asked: Set<string>,
    ): AssetFetch {
        const barrier = new HostAssetBarrier(this.onShownChanged, (peerId) => {
            const held = guests.get(peerId)?.heldAssets;
            entries.forEach(({ sha256 }) => held?.add(sha256));
        });
        for (const peerId of guests.keys()) {
            entries.forEach(({ sha256 }) =>
                asked.add(askedKey(peerId, sha256)),
            );
        }
        const fetch: AssetFetch = {
            cancel: () => barrier.cancel(),
            result: barrier.fetch(entries, guests).finally(() => {
                this.running.delete(fetch);
                this.onShownChanged();
            }),
        };
        this.running.set(fetch, barrier);
        return fetch;
    }

    handlePeerProgress(peerId: string, update: AssetProgressUpdate): void {
        for (const barrier of [...this.running.values()]) {
            barrier.handlePeerProgress(peerId, update);
        }
    }

    handlePeerDisconnected(peerId: string): void {
        for (const barrier of [...this.running.values()]) {
            barrier.handlePeerDisconnected(peerId);
        }
    }

    /** The download that is shown, or null if none has anything to show. */
    getShown(): { fetch: AssetFetch; state: SessionAssetSyncState } | null {
        for (const [fetch, barrier] of this.running) {
            const state = barrier.getState();
            if (state) {
                return { fetch, state };
            }
        }
        return null;
    }
}

const askedKey = (peerId: string, sha256: string) => `${peerId}:${sha256}`;
