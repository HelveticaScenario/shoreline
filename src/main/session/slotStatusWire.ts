import type { SlotStatusEntry } from '../../shared/dsl/slotTypes';

/**
 * Limits on the slot statuses a `run` command carries. Peers drop a command
 * that breaks them, so the host cuts its statuses to fit before sending.
 */
export const SLOT_STATUS_LIMITS = {
    blockerLength: 512,
    blockers: 128,
    /** A slot id's prefix plus the 512 characters `SLOT_ID_RE` allows. */
    idLength: 520,
    messageLength: 2048,
    nameLength: 256,
    statuses: 512,
} as const;

function truncate(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * `statuses` within `SLOT_STATUS_LIMITS`: long texts end in an ellipsis,
 * lists keep their first entries, and a status whose id is too long to send
 * is left out.
 */
export function clampSlotStatuses(
    statuses: readonly SlotStatusEntry[],
): SlotStatusEntry[] {
    const limits = SLOT_STATUS_LIMITS;
    return statuses
        .filter((s) => s.id.length > 0 && s.id.length <= limits.idLength)
        .slice(0, limits.statuses)
        .map((s) => ({
            ...s,
            name: s.name === null ? null : truncate(s.name, limits.nameLength),
            ...(s.message !== undefined
                ? { message: truncate(s.message, limits.messageLength) }
                : {}),
            ...(s.blockers !== undefined
                ? {
                      blockers: s.blockers
                          .slice(0, limits.blockers)
                          .map((b) => truncate(b, limits.blockerLength)),
                  }
                : {}),
        }));
}
