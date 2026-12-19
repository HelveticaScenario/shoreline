import { SlotRegistry, type SlotMergePlan } from './dsl/slotRegistry';

/** The committed slot snapshots of the buffer the engine last played. */
let committedSlots: { key: string; registry: SlotRegistry } | null = null;

const slotSourceKey = (sourceId: string | undefined): string =>
    sourceId ?? '__default__';

/**
 * The committed registry of `sourceId`'s buffer, or a detached one that
 * replaces it only once a run of that buffer commits, so a refused run of
 * another buffer leaves the playing buffer's snapshots in place.
 */
export function slotRegistryFor(sourceId: string | undefined): SlotRegistry {
    return committedSlots?.key === slotSourceKey(sourceId)
        ? committedSlots.registry
        : new SlotRegistry();
}

export function commitSlotRegistry(
    sourceId: string | undefined,
    registry: SlotRegistry,
    plan: SlotMergePlan,
): void {
    registry.commit(plan.nextCommitted);
    committedSlots = { key: slotSourceKey(sourceId), registry };
}

export function clearSlotRegistries(): void {
    committedSlots = null;
}
