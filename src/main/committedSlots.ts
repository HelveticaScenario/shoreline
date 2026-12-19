import type { SemanticControlIntent } from '../shared/sessionTypes';
import { assembleSnapshots, SlotRegistry } from './dsl/slotRegistry';
import {
    commitControlToRegistry,
    patchRunSource,
    type LiveControlCommitOptions,
} from './session/hostCommittedControl';
import type { UpdateLedger } from './updateLedger';

/**
 * A registry holding the latest submitted slot snapshots of `sourceId`'s
 * buffer, which its next run holds broken slots at, or an empty one when the
 * latest run is of another buffer, so a refused run of another buffer leaves
 * the playing buffer's snapshots in place.
 */
export function registryFor(
    ledger: UpdateLedger,
    sourceId: string | undefined,
): SlotRegistry {
    const registry = new SlotRegistry();
    registry.commit(ledger.latestSubmitted(sourceId ?? null));
    return registry;
}

/**
 * Commits a control edit the engine applied live into what plays and the
 * runs of its buffer waiting to, which the engine plays with the edit too
 * once they land.
 */
export function applyLiveControl(
    ledger: UpdateLedger,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): void {
    ledger.revise(({ snapshots, source }) => {
        const registry = new SlotRegistry();
        registry.commit(snapshots);
        const committed = commitControlToRegistry(registry, intent, options);
        if (!committed) {
            return null;
        }
        return {
            snapshots: registry.snapshots,
            source:
                patchRunSource(source, committed, intent, options) ??
                assembleSnapshots(registry.snapshots),
        };
    });
}
