import { CommittedSlots } from '../committedSlots';
import {
    assembleCommittedSource,
    type CommittedSlot,
} from '../dsl/slotRegistry';
import type { TransportSnapshot } from '@modular/core';
import { PlayedRuns } from '../playedRuns';
import { submittedRun } from './submittedRun';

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

/** The source `snapshots` assemble to. */
export const assembleSnapshots = (
    snapshots: ReadonlyMap<string, CommittedSlot>,
): string =>
    assembleCommittedSource(
        [...snapshots.values()].sort((a, b) => a.order - b.order),
    );

/** The text of `const` slot `const:<label>`, a slider standing at `value`. */
export const sliderText = (label: string, value: number): string =>
    `const ${label} = $slider('${label}', ${value}, 0, 5)`;

/**
 * The engine's runs as `PlayedRuns` reads them, with runs a test submits and
 * settles itself. An update lands only after every one before it has landed
 * or been replaced, as in the engine.
 */
export function playedRunsWithEngine() {
    const engine = { applied: 0, cancelled: 0 };
    const committed = new CommittedSlots();
    const playedRuns = new PlayedRuns(committed, {
        getTransportState: () =>
            ({
                lastAppliedUpdateId: engine.applied,
                lastCancelledUpdateId: engine.cancelled,
            }) as TransportSnapshot,
    });
    /** Records a run of `snapshots`, its source assembled from them. */
    const submit = (
        updateId: number,
        snapshots: ReadonlyMap<string, CommittedSlot>,
        sourceId: string | undefined = 'song',
    ) => {
        const source = assembleSnapshots(snapshots);
        const run = submittedRun('');
        committed.record(
            sourceId,
            source,
            {
                ...run,
                sub: {
                    ...run.sub,
                    plan: { ...run.sub.plan, nextCommitted: snapshots },
                },
            },
            updateId,
        );
        playedRuns.submitted();
    };
    return {
        cancel: (updateId: number) => {
            engine.cancelled = updateId;
        },
        /** Stops the engine, which then plays nothing. */
        clear: () => playedRuns.clear(() => committed.clear()),
        committed,
        /** The audio thread swaps in update `updateId`. */
        land: (updateId: number) => {
            engine.applied = Math.max(engine.applied, updateId);
        },
        playedRuns,
        /** Records `source`, from `sourceId`'s buffer, as update `updateId`. */
        recordSource: (sourceId: string, source: string, updateId: number) => {
            committed.record(sourceId, source, submittedRun(source), updateId);
            playedRuns.submitted();
        },
        /** Commits a move of slider `label` to `value`, as a live control edit does. */
        moveSlider: (label: string, value: number) =>
            playedRuns.revise(() =>
                committed.applyLiveControl(
                    {
                        bufferPath: 'song.sl',
                        group: [label],
                        kind: 'slider',
                        label,
                        value,
                    },
                    {},
                    engine.applied,
                    engine.cancelled,
                ),
            ),
        submit,
        /** The update ids the engine last landed and cancelled. */
        updateIds: () => ({ ...engine }),
    };
}
