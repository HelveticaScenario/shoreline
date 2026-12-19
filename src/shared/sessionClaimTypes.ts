/** Ownership claim on a top-level patch slot (typically a track/group/bus) inside a session buffer. */
export interface SlotClaimRecord {
    slotId: string;
    peerId: string;
    mode: 'auto' | 'explicit';
    since: number;
}

/** Per-buffer slot claims map, keyed by canonical `slotId` (e.g. `"track:bass"`). */
export type BufferSlotClaims = Record<string, SlotClaimRecord>;

/** Session-wide slot claims map, keyed by workspace-relative POSIX buffer path. */
export type SessionSlotClaims = Record<string, BufferSlotClaims>;

/** Result of a `claimSlot` RPC call. */
export interface SlotClaimResult {
    ok: boolean;
    ownerPeerId?: string;
}

/** Active lock held by one peer while dragging/controlling a slider or mixer control. */
export interface SessionControlLock {
    bufferPath: string;
    controlId: string;
    peerId: string;
    since: number;
}

/** Per-buffer active control locks, keyed by canonical `controlId`. */
export type BufferControlLocks = Record<string, SessionControlLock>;

/** Session-wide active control locks, keyed by workspace-relative POSIX buffer path. */
export type SessionControlLocks = Record<string, BufferControlLocks>;
