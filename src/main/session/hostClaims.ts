import type {
    BufferSlotClaims,
    SessionSlotClaims,
    SlotClaimRecord,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import { matchesOrUnder, remapPath } from './hostPlayback';

const SLOT_ID_RE = /^(?:track|const|setting|call):[^\s]{1,120}$/;
const MAX_CLAIMS_PER_BUFFER = 128;

export function isValidClaimSlotId(slotId: string): boolean {
    return SLOT_ID_RE.test(slotId);
}

/**
 * Authoritative Host store for per-buffer slot ownership claims.
 *
 * - `mode: 'auto'` claims a slot only if currently unclaimed (never steals).
 * - `mode: 'explicit'` claims an unclaimed slot, renews the caller's own claim
 *   as explicit, or takes over when `takeover` is true (any peer may manually
 *   take ownership of a slot).
 * - Disconnecting peers automatically release all their claimed slots.
 */
export class HostClaimStore {
    private readonly claims = new Map<string, Map<string, SlotClaimRecord>>();

    claim(
        normalizedPath: string,
        slotId: string,
        peerId: string,
        mode: 'auto' | 'explicit',
        takeover = false,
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
            if (mode === 'explicit' && takeover) {
                bySlot!.set(slotId, { mode, peerId, since: now, slotId });
                return { changed: true, ok: true, ownerPeerId: peerId };
            }
            return { changed: false, ok: false, ownerPeerId: existing.peerId };
        }

        if (bySlot && bySlot.size >= MAX_CLAIMS_PER_BUFFER) {
            return { changed: false, ok: false };
        }
        if (!bySlot) {
            bySlot = new Map();
            this.claims.set(normalizedPath, bySlot);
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
        for (const slotId of [...bySlot.keys()]) {
            if (!liveSlotIds.has(slotId)) {
                bySlot.delete(slotId);
                changed = true;
            }
        }
        if (bySlot.size === 0) {
            this.claims.delete(normalizedPath);
        }
        return changed;
    }

    release(
        normalizedPath: string,
        slotId: string,
        peerId: string,
        force = false,
    ): boolean {
        const bySlot = this.claims.get(normalizedPath);
        const existing = bySlot?.get(slotId);
        if (!existing) {
            return false;
        }
        if (existing.peerId !== peerId && !force) {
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
        slotIds: Iterable<string>,
    ): boolean {
        const bySlot = this.claims.get(normalizedPath);
        if (!bySlot) {
            return false;
        }
        let changed = false;
        for (const slotId of slotIds) {
            const existing = bySlot.get(slotId);
            if (existing && existing.peerId === peerId) {
                bySlot.delete(slotId);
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
