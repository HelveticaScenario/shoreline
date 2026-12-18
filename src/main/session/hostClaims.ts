import { facetCovers, facetsConflict, parseFacetId } from '@shoreline/lang';
import { isValidClaimSlotId } from '../../shared/sessionPaths';
import type {
    BufferSlotClaims,
    SessionSlotClaims,
    SlotClaimRecord,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import { matchesOrUnder, remapPath } from './hostPlayback';

const MAX_CLAIMS_PER_BUFFER = 2048;

export { isValidClaimSlotId };

/**
 * Authoritative Host store for per-buffer slot & semantic-facet ownership claims.
 *
 * Invariant: no two active claims in a buffer ever conflict hierarchically
 * (`facetsConflict(a, b)` is always false for `a !== b`), so sibling facets
 * on the same track (e.g. `track:kick::state` and `track:kick::tr808.kick.tone`)
 * can be owned concurrently by different peers while each facet has one
 * unambiguous owner.
 *
 * - Last editor is owner: `takeover: true` (default for both `auto` edits and
 *   `explicit` manual takes) transfers any conflicting claim to the caller.
 * - `takeover: false` claims only when no other peer holds a conflicting claim.
 * - Disconnecting peers automatically release all their claimed slots/facets.
 */
export class HostClaimStore {
    private readonly claims = new Map<string, Map<string, SlotClaimRecord>>();

    claim(
        normalizedPath: string,
        slotId: string,
        peerId: string,
        mode: 'auto' | 'explicit',
        takeover = true,
        now = Date.now(),
    ): SlotClaimResult & { changed: boolean } {
        if (!isValidClaimSlotId(slotId)) {
            return { changed: false, ok: false };
        }
        let bySlot = this.claims.get(normalizedPath);
        const existing = bySlot?.get(slotId);

        if (existing) {
            if (existing.peerId === peerId) {
                if (mode === 'explicit' && existing.mode !== 'explicit') {
                    bySlot!.set(slotId, {
                        mode: 'explicit',
                        peerId,
                        since: existing.since,
                        slotId,
                    });
                    return { changed: true, ok: true, ownerPeerId: peerId };
                }
                return { changed: false, ok: true, ownerPeerId: peerId };
            }
            if (!takeover) {
                return {
                    changed: false,
                    ok: false,
                    ownerPeerId: existing.peerId,
                };
            }
            bySlot!.set(slotId, { mode, peerId, since: now, slotId });
            return { changed: true, ok: true, ownerPeerId: peerId };
        }

        // Check hierarchical conflicts (parent slot vs sub-facet, or ancestor vs child facet).
        const conflicting: SlotClaimRecord[] = [];
        if (bySlot) {
            for (const rec of bySlot.values()) {
                if (facetsConflict(slotId, rec.slotId)) {
                    conflicting.push(rec);
                }
            }
        }

        // If the caller already holds an explicit ancestor covering `slotId`
        // (e.g. manually claimed whole `track:kick`) and this is an `auto` edit
        // inside it, preserve the explicit whole-track claim.
        if (
            mode === 'auto' &&
            conflicting.some(
                (rec) =>
                    rec.peerId === peerId &&
                    rec.mode === 'explicit' &&
                    facetCovers(rec.slotId, slotId),
            )
        ) {
            return { changed: false, ok: true, ownerPeerId: peerId };
        }

        const otherConflict = conflicting.find((rec) => rec.peerId !== peerId);
        if (otherConflict && !takeover) {
            return {
                changed: false,
                ok: false,
                ownerPeerId: otherConflict.peerId,
            };
        }

        const projectedSize = (bySlot?.size ?? 0) - conflicting.length + 1;
        if (projectedSize > MAX_CLAIMS_PER_BUFFER) {
            return { changed: false, ok: false };
        }
        if (!bySlot) {
            bySlot = new Map();
            this.claims.set(normalizedPath, bySlot);
        }
        for (const rec of conflicting) {
            bySlot.delete(rec.slotId);
        }
        bySlot.set(slotId, { mode, peerId, since: now, slotId });
        return { changed: true, ok: true, ownerPeerId: peerId };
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

    pruneCleanAutoClaims(
        normalizedPath: string,
        isClean: (claimId: string) => boolean,
    ): boolean {
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return false;
        }
        let changed = false;
        for (const [claimId, rec] of [...bySlot]) {
            if (rec.mode === 'auto' && isClean(claimId)) {
                bySlot.delete(claimId);
                changed = true;
            }
        }
        if (bySlot.size === 0) {
            this.claims.delete(normalizedPath);
        }
        return changed;
    }

    release(normalizedPath: string, slotId: string, peerId: string): boolean {
        const bySlot = this.claims.get(normalizedPath);
        const existing = bySlot?.get(slotId);
        if (!existing || existing.peerId !== peerId) {
            return false;
        }
        bySlot!.delete(slotId);
        if (bySlot!.size === 0) {
            this.claims.delete(normalizedPath);
        }
        return true;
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

    slotsClaimedByOthers(normalizedPath: string, peerId: string): Set<string> {
        const out = new Set<string>();
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return out;
        }
        for (const [slotId, rec] of bySlot) {
            if (rec.peerId !== peerId) {
                out.add(slotId);
            }
        }
        return out;
    }

    /** Clear all auto-created claims across all buffers (e.g. on playback stop). */
    clearAutoClaims(): boolean {
        return this.clearAutoClaimsExcept(null);
    }

    /** Clear auto-created claims on all buffers except `keepPath` (or all if `null`). */
    clearAutoClaimsExcept(keepPath: string | null): boolean {
        let changed = false;
        for (const [path, bySlot] of [...this.claims]) {
            if (keepPath !== null && path === keepPath) {
                continue;
            }
            for (const [slotId, rec] of [...bySlot]) {
                if (rec.mode === 'auto') {
                    bySlot.delete(slotId);
                    changed = true;
                }
            }
            if (bySlot.size === 0) {
                this.claims.delete(path);
            }
        }
        return changed;
    }

    releaseAllForPeer(peerId: string): boolean {
        let changed = false;
        for (const [path, bySlot] of [...this.claims]) {
            for (const [slotId, rec] of [...bySlot]) {
                if (rec.peerId === peerId) {
                    bySlot.delete(slotId);
                    changed = true;
                }
            }
            if (bySlot.size === 0) {
                this.claims.delete(path);
            }
        }
        return changed;
    }

    remapPath(oldNorm: string, newNorm: string): boolean {
        let changed = false;
        const next = new Map<string, Map<string, SlotClaimRecord>>();
        for (const [path, bySlot] of this.claims) {
            const remapped = remapPath(path, oldNorm, newNorm);
            if (remapped !== path) {
                changed = true;
            }
            next.set(remapped, bySlot);
        }
        if (changed) {
            this.claims.clear();
            for (const [path, bySlot] of next) {
                this.claims.set(path, bySlot);
            }
        }
        return changed;
    }

    deletePath(normalized: string): boolean {
        let changed = false;
        for (const path of [...this.claims.keys()]) {
            if (matchesOrUnder(path, normalized)) {
                this.claims.delete(path);
                changed = true;
            }
        }
        return changed;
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
