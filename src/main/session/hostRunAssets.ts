import type { AssetManifestEntry } from '../../shared/sessionTypes';
import {
    cleanAssetLiteral,
    findReferencedManifestEntries,
    indexManifest,
    lookupManifestEntry,
} from './assetHelpers';
import type { HostAssetStore } from './hostAssetStore';
import type { HostFileStore } from './hostFileStore';

function matchManifestEntries(
    source: string,
    accessedAssets: readonly string[],
    manifest: readonly AssetManifestEntry[],
): { entries: AssetManifestEntry[]; unindexed: string[] } {
    const index = indexManifest(manifest);
    const matched = new Map<string, AssetManifestEntry>();
    const unindexed: string[] = [];
    for (const raw of accessedAssets) {
        const cleaned = cleanAssetLiteral(raw);
        if (!cleaned || cleaned.startsWith('builtin/')) {
            continue;
        }
        const exact = lookupManifestEntry(index, cleaned);
        if (exact) {
            matched.set(exact.path, exact);
        } else {
            unindexed.push(cleaned);
        }
    }
    for (const entry of findReferencedManifestEntries(source, index)) {
        matched.set(entry.path, entry);
    }
    return { entries: [...matched.values()], unindexed };
}

/** Finds the workspace assets a run reads, by the host's manifest. */
export class HostRunAssets {
    /**
     * Accessed asset paths still missing from the manifest after a refresh,
     * so a run does not relist the workspace for them again until the
     * workspace changes.
     */
    private readonly unindexedAfterRefresh = new Set<string>();

    constructor(
        private readonly store: HostAssetStore,
        private readonly files: HostFileStore,
    ) {}

    /** Forgets assets known to be unindexed, after the workspace changes. */
    clearUnindexed(): void {
        this.unindexedAfterRefresh.clear();
    }

    /**
     * The entries `source` names and those of `accessedAssets`, relisting the
     * workspace once for any it does not know.
     */
    async entriesOf(
        source: string,
        accessedAssets: readonly string[],
        assertCurrent: () => void,
    ): Promise<AssetManifestEntry[]> {
        const match = async () => {
            const manifest = await this.store.waitReady();
            assertCurrent();
            return matchManifestEntries(source, accessedAssets, manifest);
        };
        let matched = await match();
        if (matched.unindexed.some((p) => !this.unindexedAfterRefresh.has(p))) {
            await this.files.refreshWorkspace();
            assertCurrent();
            matched = await match();
            for (const p of matched.unindexed) {
                this.unindexedAfterRefresh.add(p);
            }
        }
        return matched.entries;
    }
}
