import { useRef, useState } from 'react';
import type { TransportSnapshot } from '../../../shared/ipcTypes';
import electronAPI from '../../electronAPI';
import { PendingRuns, type RunSettlement } from '../pendingRuns';

/** How often the outcomes of waiting runs are asked for while the
 *  transport's update ids hold still. */
const QUERY_INTERVAL_MS = 250;

function updateIdsOf(transport: TransportSnapshot): string {
    return `${transport.lastAppliedUpdateId}:${transport.lastLandedUpdateId}:${transport.lastCancelledUpdateId}`;
}

/**
 * The runs waiting on the audio thread, settled from the engine's outcomes
 * as the transport polls: whenever its update ids move, and every
 * `QUERY_INTERVAL_MS` besides, so a run no transport id names still
 * settles. A stop's `clear` drops the answers of queries in flight.
 */
export function usePendingRuns<T>() {
    const [runs] = useState(() => new PendingRuns<T>());
    const queryRef = useRef({
        askedAt: 0,
        gen: 0,
        inFlight: false,
        updateIds: '',
    });

    const settle = (
        transport: TransportSnapshot,
        apply: (settlement: RunSettlement<T>) => void,
    ) => {
        const query = queryRef.current;
        const updateIds = updateIdsOf(transport);
        const now = performance.now();
        if (
            runs.size === 0 ||
            query.inFlight ||
            (updateIds === query.updateIds &&
                now - query.askedAt < QUERY_INTERVAL_MS)
        ) {
            return;
        }
        query.inFlight = true;
        query.updateIds = updateIds;
        query.askedAt = now;
        const gen = query.gen;
        void electronAPI.synthesizer
            .updateOutcomes(runs.ids())
            .then((outcomes) => {
                if (gen === query.gen) {
                    for (const settlement of runs.settle(outcomes)) {
                        apply(settlement);
                    }
                }
            })
            .catch(() => {})
            .finally(() => {
                if (gen === query.gen) {
                    query.inFlight = false;
                }
            });
    };

    const clear = () => {
        const query = queryRef.current;
        query.gen += 1;
        query.inFlight = false;
        query.updateIds = '';
        return runs.clear();
    };

    /** Adds a run, asking for its outcome on the next poll. */
    const add: PendingRuns<T>['add'] = (run) => {
        queryRef.current.updateIds = '';
        runs.add(run);
    };

    return { add, clear, runs, settle };
}
