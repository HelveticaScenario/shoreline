import { useSyncExternalStore } from 'react';
import type { AuditionMark } from '../../shared/auditionTypes';

/** What plays, or waits to: a history node auditioned, or the buffer itself. */
export type AuditionPlay = AuditionMark | 'buffer';

export interface AuditionState {
    /** What plays now, or null when nothing does. */
    sounding: AuditionPlay | null;
    /** What the newest waiting run newer than the one shown plays, or null
     *  when none waits. */
    queued: AuditionPlay | null;
}

export const IDLE_AUDITION: AuditionState = { queued: null, sounding: null };

const samePlay = (a: AuditionPlay | null, b: AuditionPlay | null): boolean =>
    a === b ||
    (a !== null &&
        b !== null &&
        a !== 'buffer' &&
        b !== 'buffer' &&
        a.nodeId === b.nodeId &&
        a.label === b.label &&
        a.by === b.by);

export interface AuditionStore {
    set: (next: AuditionState) => void;
    /**
     * Publishes what plays: `sounding`, what a run just shown plays, else
     * what already does, and as queued what `newestWaiting` plays, the
     * newest run waiting after it as `PendingRuns.newestWaiting` finds it.
     */
    publish: (
        newestWaiting: { payload: { play: AuditionPlay } } | null,
        sounding?: AuditionPlay,
    ) => void;
    getSnapshot: () => AuditionState;
    subscribe: (listener: () => void) => () => void;
}

export function createAuditionStore(): AuditionStore {
    let state = IDLE_AUDITION;
    const listeners = new Set<() => void>();
    const set = (next: AuditionState) => {
        if (
            samePlay(next.sounding, state.sounding) &&
            samePlay(next.queued, state.queued)
        ) {
            return;
        }
        state = next;
        listeners.forEach((listener) => listener());
    };
    return {
        set,
        publish: (newestWaiting, sounding) =>
            set({
                queued: newestWaiting?.payload.play ?? null,
                sounding: sounding ?? state.sounding,
            }),
        getSnapshot: () => state,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

/** What this window plays and has queued, from the runs it applied. */
export const auditionStore = createAuditionStore();

export function useAudition(): AuditionState {
    return useSyncExternalStore(
        auditionStore.subscribe,
        auditionStore.getSnapshot,
    );
}
