import { parseFacetId } from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionSlotClaims,
    SlotClaimRecord,
} from '../../shared/sessionTypes';
import { deleteMapKeysUnder, remapMapKeys } from './sessionPathMaps';

/** The owner of each pending edit of one slot, by slot or facet id. */
export type SlotOwners = ReadonlyMap<string, string>;

/**
 * Who last edited each pending slot and facet of each buffer. A claim ends
 * only when its edit is committed, reverted or taken by a later editor, never
 * when its owner leaves.
 */
export class HostClaimStore {
    private readonly claims = new Map<string, Map<string, SlotClaimRecord>>();

    /** Replaces every claim on `slotId`. Returns whether any changed. */
    setSlot(path: string, slotId: string, owners: SlotOwners): boolean {
        const claims = this.claims.get(path) ?? new Map();
        let changed = false;
        for (const id of [...claims.keys()]) {
            if (parseFacetId(id).slotId === slotId && !owners.has(id)) {
                claims.delete(id);
                changed = true;
            }
        }
        for (const [id, peerId] of owners) {
            if (claims.get(id)?.peerId !== peerId) {
                claims.set(id, { peerId, slotId: id });
                changed = true;
            }
        }
        if (claims.size > 0) {
            this.claims.set(path, claims);
        } else {
            this.claims.delete(path);
        }
        return changed;
    }

    /** The claims of every other peer, whether present or gone. */
    slotsClaimedByOthers(path: string, peerId: string): Set<string> {
        const out = new Set<string>();
        for (const [slotId, rec] of this.claims.get(path) ?? []) {
            if (rec.peerId !== peerId) {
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

    remapPath(oldPath: string, newPath: string): boolean {
        return remapMapKeys(this.claims, oldPath, newPath);
    }

    deletePath(path: string): boolean {
        return deleteMapKeysUnder(this.claims, path);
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
