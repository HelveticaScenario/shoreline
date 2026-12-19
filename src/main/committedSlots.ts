import type { DslExecuteRequest } from '../shared/ipcTypes';
import type { SemanticControlIntent } from '../shared/sessionTypes';
import type { AuditionReturns } from './audition/auditionReturns';
import {
    assembleSnapshots,
    SlotRegistry,
    type CommittedSlot,
} from './dsl/slotRegistry';
import {
    commitControlToRegistry,
    patchRunSource,
    type LiveControlCommitOptions,
} from './session/hostCommittedControl';
import type { UpdateLedger } from './updateLedger';

interface SlotsAndSource {
    snapshots: ReadonlyMap<string, CommittedSlot>;
    source: string;
}

/**
 * A registry holding the latest submitted slot snapshots of `sourceId`'s
 * buffer, which its next run holds broken slots at, or an empty one when the
 * latest run is of another buffer, so a refused run of another buffer leaves
 * the playing buffer's snapshots in place. While auditions hold a return
 * point, the buffer's snapshots are the point's, never an auditioned node's,
 * and none when nothing played before them.
 */
export function registryFor(
    ledger: UpdateLedger,
    sourceId: string | undefined,
    returns: Pick<AuditionReturns, 'returnPoint'>,
): SlotRegistry {
    const registry = new SlotRegistry();
    registry.commit(
        latestBufferRun(ledger, sourceId, returns)?.snapshots ?? new Map(),
    );
    return registry;
}

/**
 * The run of `sourceId`'s buffer `registryFor` plans from, with its source:
 * the latest submitted, or the return point while auditions hold one. Null
 * when the latest run is of another buffer, or nothing played before the
 * auditions.
 */
export function latestBufferRun(
    ledger: Pick<UpdateLedger, 'latestRun'>,
    sourceId: string | undefined,
    returns: Pick<AuditionReturns, 'returnPoint'>,
): SlotsAndSource | null {
    const held = returns.returnPoint();
    if (held === null) {
        return ledger.latestRun(sourceId ?? null);
    }
    return held.point?.sourceId === (sourceId ?? null) ? held.point : null;
}

/**
 * The registry run `request` plans against: its buffer's (`registryFor`), or
 * an empty one for an audition, which plays its node whole.
 */
export function planningRegistry(
    ledger: UpdateLedger,
    { audition, sourceId }: Pick<DslExecuteRequest, 'audition' | 'sourceId'>,
    returns: Pick<AuditionReturns, 'returnPoint'>,
): SlotRegistry {
    return audition
        ? new SlotRegistry()
        : registryFor(ledger, sourceId, returns);
}

/**
 * A run's slot snapshots and source with a live control edit committed, or
 * null when the edit changes nothing in them.
 */
export function withLiveControl(
    run: SlotsAndSource,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): SlotsAndSource | null {
    const registry = new SlotRegistry();
    registry.commit(run.snapshots);
    const committed = commitControlToRegistry(registry, intent, options);
    if (!committed) {
        return null;
    }
    return {
        snapshots: registry.snapshots,
        source:
            patchRunSource(run.source, committed, intent, options) ??
            assembleSnapshots(registry.snapshots),
    };
}

/**
 * Commits a control edit the engine applied live into what plays and the
 * runs of its buffer waiting to, which the engine plays with the edit too
 * once they land. An audition keeps its node's text.
 */
export function applyLiveControl(
    ledger: UpdateLedger,
    returns: Pick<AuditionReturns, 'isAudition'>,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): void {
    ledger.revise((run) =>
        returns.isAudition(run.updateId)
            ? null
            : withLiveControl(run, intent, options),
    );
}
