import type { QueuedTrigger } from '@modular/core';
import {
    diffSlotFacets,
    facetsConflict,
    spliceSlotFacets,
    type FacetParamResolver,
} from '@shoreline/lang';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import type { CommittedSlot, SlotRegistry } from '../dsl/slotRegistry';
import { placeSlots } from '../dsl/slots/slotOrder';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

export type CommittedSlots = ReadonlyMap<string, CommittedSlot>;

/** One performer's update waiting for its bar, by what it changed. */
export interface QueuedRun {
    readonly senderId: string;
    readonly trigger: QueuedTrigger;
    readonly bufferPath: string;
    readonly before: CommittedSlots;
    readonly after: CommittedSlots;
}

/** What the engines play until the queued update lands. */
export interface PlayingState {
    bufferPath: string | null;
    readonly registry: SlotRegistry;
    readonly clock: SessionClockState;
    lastPlayback: SessionPlaybackCommand | null;
}

/** The runs one queued update holds, and what plays until it lands. */
export interface QueuedUpdate {
    readonly playing: PlayingState;
    runs: readonly QueuedRun[];
}

/** A patch after `runs`, with each run's change as it applied there. */
export interface ReplayedRuns {
    readonly bufferPath: string | null;
    readonly slots: CommittedSlots;
    readonly runs: readonly QueuedRun[];
}

/** `slot` with what `run` changed in it, or `slot` itself when nothing applies. */
function withRunEdits(
    slot: CommittedSlot,
    before: CommittedSlot,
    after: CommittedSlot,
    paramResolver: FacetParamResolver | undefined,
): CommittedSlot {
    if (slot.sourceText === before.sourceText) {
        return after;
    }
    const diff = (from: string) =>
        diffSlotFacets(from, after.sourceText, after.id, 0, paramResolver).map(
            (f) => f.facetId,
        );
    const edited = diff(before.sourceText);
    const allowed = new Set(
        diff(slot.sourceText).filter((id) =>
            edited.some((own) => facetsConflict(own, id)),
        ),
    );
    const { changed, sourceText } = spliceSlotFacets(
        slot.sourceText,
        after.sourceText,
        after.id,
        allowed,
        paramResolver,
    );
    return changed
        ? {
              ...slot,
              hardDeps: [...new Set([...slot.hardDeps, ...after.hardDeps])],
              sourceText,
          }
        : slot;
}

/** `slots` with what `run` added, changed and removed. */
function applyRun(
    slots: CommittedSlots,
    run: QueuedRun,
    paramResolver: FacetParamResolver | undefined,
): CommittedSlots {
    const next = new Map(slots);
    const touched = new Set<string>();
    for (const id of run.before.keys()) {
        if (!run.after.has(id)) {
            next.delete(id);
        }
    }
    for (const [id, after] of run.after) {
        const before = run.before.get(id);
        if (before?.sourceText === after.sourceText) {
            continue;
        }
        const slot = next.get(id);
        if (!before) {
            next.set(id, after);
            touched.add(id);
        } else if (slot) {
            next.set(id, withRunEdits(slot, before, after, paramResolver));
            touched.add(id);
        }
    }
    const documentIds = [...run.after.values()]
        .sort((a, b) => a.order - b.order)
        .map(({ id }) => id);
    placeSlots(next, slots, documentIds, touched);
    return next;
}

/**
 * What plays once `runs` apply to `playing`, whatever else they were queued
 * with. A run of another buffer plays that buffer whole.
 */
export function replayRuns(
    playing: PlayingState,
    runs: readonly QueuedRun[],
    paramResolver: FacetParamResolver | undefined,
): ReplayedRuns {
    let { bufferPath } = playing;
    let slots = playing.registry.snapshots;
    const replayed: QueuedRun[] = [];
    for (const run of runs) {
        const before =
            run.bufferPath === bufferPath
                ? slots
                : new Map<string, CommittedSlot>();
        const after =
            run.bufferPath === bufferPath
                ? applyRun(slots, run, paramResolver)
                : run.after;
        ({ bufferPath } = run);
        slots = after;
        replayed.push({ ...run, after, before });
    }
    return {
        bufferPath,
        runs: replayed,
        slots,
    };
}

/** Whether two sets of slots play the same. */
export function playsTheSame(a: CommittedSlots, b: CommittedSlots): boolean {
    return (
        a.size === b.size &&
        [...a].every(([id, slot]) => b.get(id)?.sourceText === slot.sourceText)
    );
}

/** Whether `update` plays or replaces anything at or under `path`. */
export function involvesPath(update: QueuedUpdate, path: string): boolean {
    return [
        update.playing.bufferPath,
        ...update.runs.map((r) => r.bufferPath),
    ].some((p) => p !== null && matchesOrUnder(p, path));
}

/** `runs` with their buffers carried along by a rename. */
export function remapRuns(
    runs: readonly QueuedRun[],
    oldPath: string,
    newPath: string,
): QueuedRun[] {
    return runs.map((run) => ({
        ...run,
        bufferPath: remapPath(run.bufferPath, oldPath, newPath),
    }));
}

/** `playback` with its buffer carried along by a rename. */
export function remapPlayback(
    playback: SessionPlaybackCommand | null,
    oldPath: string,
    newPath: string,
): SessionPlaybackCommand | null {
    return playback?.kind === 'run'
        ? {
              ...playback,
              bufferPath: remapPath(playback.bufferPath, oldPath, newPath),
          }
        : playback;
}
