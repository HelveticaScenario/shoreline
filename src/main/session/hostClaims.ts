import { facetCovers, facetsConflict, parseFacetId } from '@shoreline/lang';
import { isValidClaimSlotId } from '../../shared/sessionPaths';
import type {
    BufferSlotClaims,
    SessionSlotClaims,
    SlotClaimRecord,
} from '../../shared/sessionTypes';
import { deleteMapKeysUnder, remapMapKeys } from './sessionPathMaps';

const MAX_CLAIMS_PER_BUFFER = 2048;

/**
 * Authoritative Host store of who last edited each pending slot and semantic
 * facet of each buffer. A claim ends only when its edit is committed,
 * reverted or taken by a later editor, never when its owner leaves.
 *
 * Invariant: no two active claims in a buffer ever conflict hierarchically
 * (`facetsConflict(a, b)` is always false for `a !== b`), so sibling facets
 * on the same track (e.g. `track:kick::state` and `track:kick::tr808.kick.tone`)
 * can be owned concurrently by different peers while each facet has one
 * unambiguous owner.
 */
export class HostClaimStore {
    private readonly claims = new Map<string, Map<string, SlotClaimRecord>>();

    /**
     * Gives `slotId` to `peerId`, taking it and every conflicting claim from
     * their owners. Returns whether any claim changed.
     */
    claim(normalizedPath: string, slotId: string, peerId: string): boolean {
        if (!isValidClaimSlotId(slotId)) {
            return false;
        }
        let bySlot = this.claims.get(normalizedPath);
        const existing = bySlot?.get(slotId);
        if (existing?.peerId === peerId) {
            return false;
        }

        // Conflicts are a slot against its own facets, or a facet against its
        // ancestors and children.
        const conflicting: string[] = [];
        for (const claimId of bySlot?.keys() ?? []) {
            if (claimId !== slotId && facetsConflict(slotId, claimId)) {
                conflicting.push(claimId);
            }
        }
        const size = (bySlot?.size ?? 0) - conflicting.length;
        if (!existing && size >= MAX_CLAIMS_PER_BUFFER) {
            return false;
        }
        if (!bySlot) {
            bySlot = new Map();
            this.claims.set(normalizedPath, bySlot);
        }
        for (const claimId of conflicting) {
            bySlot.delete(claimId);
        }
        bySlot.set(slotId, { peerId, slotId });
        return true;
    }

    pruneBufferSlots(
        normalizedPath: string,
        liveSlotIds: ReadonlySet<string>,
    ): boolean {
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return false;
        }
        let changed = false;
        for (const claimId of [...bySlot.keys()]) {
            const parentSlot = parseFacetId(claimId).slotId;
            if (!liveSlotIds.has(parentSlot)) {
                bySlot.delete(claimId);
                changed = true;
            }
        }
        if (bySlot.size === 0) {
            this.claims.delete(normalizedPath);
        }
        return changed;
    }

    pruneClean(
        normalizedPath: string,
        isClean: (claimId: string) => boolean,
    ): boolean {
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return false;
        }
        let changed = false;
        for (const claimId of [...bySlot.keys()]) {
            if (isClean(claimId)) {
                bySlot.delete(claimId);
                changed = true;
            }
        }
        if (bySlot.size === 0) {
            this.claims.delete(normalizedPath);
        }
        return changed;
    }

    releaseSlotsForPeer(
        normalizedPath: string,
        peerId: string,
        committedIds: Iterable<string>,
    ): boolean {
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return false;
        }
        const committed = [...committedIds];
        if (committed.length === 0) {
            return false;
        }
        let changed = false;
        for (const [claimId, rec] of [...bySlot]) {
            if (rec.peerId !== peerId) {
                continue;
            }
            if (committed.some((cid) => facetCovers(cid, claimId))) {
                bySlot.delete(claimId);
                changed = true;
            }
        }
        if (bySlot.size === 0) {
            this.claims.delete(normalizedPath);
        }
        return changed;
    }

    /** The claims of every other peer that `isPresent`. */
    slotsClaimedByOthers(
        normalizedPath: string,
        peerId: string,
        isPresent: (peerId: string) => boolean,
    ): Set<string> {
        const out = new Set<string>();
        for (const [slotId, rec] of this.claims.get(normalizedPath) ?? []) {
            if (rec.peerId !== peerId && isPresent(rec.peerId)) {
                out.add(slotId);
            }
        }
        return out;
    }

    /** Clears every claim outside `keepPath`, or all of them for `null`. */
    clearExcept(keepPath: string | null): boolean {
        let changed = false;
        for (const path of [...this.claims.keys()]) {
            if (path !== keepPath) {
                this.claims.delete(path);
                changed = true;
            }
        }
        return changed;
    }

    remapPath(oldNorm: string, newNorm: string): boolean {
        return remapMapKeys(this.claims, oldNorm, newNorm);
    }

    deletePath(normalized: string): boolean {
        return deleteMapKeysUnder(this.claims, normalized);
    }

    claimedSlotsForPeer(normalizedPath: string, peerId: string): string[] {
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return [];
        }
        const ids: string[] = [];
        for (const rec of bySlot.values()) {
            if (rec.peerId === peerId) {
                ids.push(rec.slotId);
            }
        }
        return ids;
    }

    /** Live view of one buffer's claims, keyed by claim id. */
    getBufferClaims(
        normalizedPath: string,
    ): ReadonlyMap<string, SlotClaimRecord> | undefined {
        return this.claims.get(normalizedPath);
    }

    getSnapshot(): SessionSlotClaims {
        const out: SessionSlotClaims = {};
        for (const [path, bySlot] of this.claims) {
            const record: BufferSlotClaims = {};
            for (const [slotId, rec] of bySlot) {
                record[slotId] = { ...rec };
            }
            out[path] = record;
        }
        return out;
    }
}
