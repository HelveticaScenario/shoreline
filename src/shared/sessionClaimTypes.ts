/**
 * The performer who last edited a pending slot or facet. The claim outlasts
 * their connection: a `peerId` missing from the session's peers left with the
 * edit pending, and gets the same id back on rejoining.
 */
export interface SlotClaimRecord {
    slotId: string;
    peerId: string;
}

/** Per-buffer slot claims map, keyed by canonical `slotId` (e.g. `"track:bass"`). */
export type BufferSlotClaims = Record<string, SlotClaimRecord>;

/** Session-wide slot claims map, keyed by workspace-relative POSIX buffer path. */
export type SessionSlotClaims = Record<string, BufferSlotClaims>;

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
