import type { PatchGraph, UpdateOutcome } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import {
    assembleSnapshots,
    SlotRegistry,
    type CommittedSlot,
    type SlotMergePlan,
} from '../dsl/slotRegistry';
import { runOfPlan, UpdateLedger } from '../updateLedger';

/** An engine whose run outcomes a test sets; a run it has not set waits. */
export class OutcomeEngine {
    readonly outcomes = new Map<number, UpdateOutcome>();

    updateOutcomes(ids: number[]): UpdateOutcome[] {
        return ids.map(
            (updateId) =>
                this.outcomes.get(updateId) ?? {
                    firedSlots: [],
                    status: 'pending',
                    updateId,
                },
        );
    }

    settle(
        updateId: number,
        status: UpdateOutcome['status'],
        firedSlots: string[] = [],
    ): void {
        this.outcomes.set(updateId, { firedSlots, status, updateId });
    }
}

/** A track slot `id` holding `text`, `order`th in its source. */
export const slot = (
    id: string,
    text: string,
    order: number,
): CommittedSlot => ({
    hardDeps: [],
    id,
    kind: 'track',
    name: id,
    order,
    sourceText: text,
    symbolicDeps: [],
});

/** Slot snapshots of `texts`, by id, in the order given. */
export const snapshotsOf = (
    texts: Record<string, string>,
): Map<string, CommittedSlot> =>
    new Map(
        Object.entries(texts).map(([id, text], order) => [
            id,
            slot(id, text, order),
        ]),
    );

/** The text of each slot of `snapshots`, by id. */
export const textsOf = (
    snapshots: ReadonlyMap<string, CommittedSlot>,
): Record<string, string> =>
    Object.fromEntries(
        [...snapshots].map(([id, { sourceText }]) => [id, sourceText]),
    );

const EMPTY_GRAPH = { modules: [], scopes: [] } as unknown as PatchGraph;

/** Records a run of `snapshots`, its source assembled from them. */
export function submit(
    ledger: UpdateLedger,
    updateId: number,
    snapshots: ReadonlyMap<string, CommittedSlot>,
    sent: 'all' | string[],
    sourceId: string | null = 'song',
): void {
    ledger.record({
        commit:
            sent === 'all'
                ? { route: 'whole', slots: [] }
                : { route: 'slots', slots: sent },
        graph: EMPTY_GRAPH,
        snapshots,
        source: assembleSnapshots(snapshots),
        sourceId,
        updateId,
    });
}

export function ledgerWithEngine() {
    const engine = new OutcomeEngine();
    return { engine, ledger: new UpdateLedger(engine) };
}

/**
 * An engine's whole-update outcomes: applied once its applied id reaches a
 * run, cancelled once its cancelled id does first.
 */
export function wholeOutcomes(engine: { applied: number; cancelled: number }) {
    return {
        updateOutcomes: (ids: number[]): UpdateOutcome[] =>
            ids.map((updateId) => ({
                firedSlots: [],
                status:
                    engine.applied >= updateId
                        ? 'applied'
                        : engine.cancelled >= updateId
                          ? 'cancelled'
                          : 'pending',
                updateId,
            })),
    };
}

/** The slot merge plan of `source` run against no committed slots. */
export const planOf = (source: string): SlotMergePlan =>
    new SlotRegistry().planMerge(
        buildPatchDocumentTree(parseShoreline(source, { recover: true })),
    );

/** Records `source`, from `sourceId`'s buffer, as whole update `updateId`. */
export function recordWhole(
    ledger: UpdateLedger,
    sourceId: string | undefined,
    source: string,
    updateId: number,
    { graph = EMPTY_GRAPH, plan = planOf(source) } = {},
): void {
    ledger.record(
        runOfPlan(plan, source, sourceId, graph, updateId, {
            route: 'whole',
            slots: [],
        }),
    );
}
