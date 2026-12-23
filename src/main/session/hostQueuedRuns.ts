import type { QueuedTrigger } from '@modular/core';
import {
    diffSlotFacets,
    facetsConflict,
    type FacetParamResolver,
} from '@shoreline/lang';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { SlotRegistry, type CommittedSlot } from '../dsl/slotRegistry';
import { placeSlots } from '../dsl/slots/slotOrder';
import {
    commitControlToRegistry,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import { spliceAllowedFacets } from './hostRunScope';
import { remapPath } from './sessionPathMaps';

export type CommittedSlots = ReadonlyMap<string, CommittedSlot>;

/** One performer's update waiting for its bar, by what it changed. */
export interface QueuedRun {
    readonly senderId: string;
    readonly trigger: QueuedTrigger;
    readonly bufferPath: string;
    /** Null when it plays its buffer whole, over nothing that played of it. */
    readonly before: CommittedSlots | null;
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
    playing: PlayingState;
    runs: readonly QueuedRun[];
}

/** What plays after some runs. */
export interface ReplayedRuns {
    readonly bufferPath: string | null;
    readonly slots: CommittedSlots;
    /** The runs that change something there. */
    readonly runs: readonly QueuedRun[];
    /** Who made the runs with a change that has nothing to apply to there. */
    readonly stranded: ReadonlySet<string>;
}

/** `slot` with what a run changed in it, or null when it has no place there. */
function withRunEdits(
    slot: CommittedSlot,
    before: CommittedSlot,
    after: CommittedSlot,
    paramResolver: FacetParamResolver | undefined,
): CommittedSlot | null {
    if (slot.sourceText === before.sourceText) {
        return after;
    }
    const edited = diffSlotFacets(
        before.sourceText,
        after.sourceText,
        after.id,
        0,
        paramResolver,
    );
    const spliced = spliceAllowedFacets(
        slot.sourceText,
        after.sourceText,
        after.id,
        (id) => edited.some(({ facetId }) => facetsConflict(facetId, id)),
        paramResolver,
    );
    if (!spliced) {
        return slot;
    }
    return spliced.changed
        ? {
              ...slot,
              hardDeps: [...new Set([...slot.hardDeps, ...after.hardDeps])],
              sourceText: spliced.sourceText,
          }
        : null;
}

/** `slots` with what a run added, changed and removed. */
function applyRun(
    slots: CommittedSlots,
    before: CommittedSlots,
    after: CommittedSlots,
    paramResolver: FacetParamResolver | undefined,
): { slots: CommittedSlots; isStranded: boolean } {
    const next = new Map(slots);
    const touched = new Set<string>();
    let isStranded = false;
    for (const id of before.keys()) {
        if (!after.has(id)) {
            next.delete(id);
        }
    }
    for (const [id, changed] of after) {
        const old = before.get(id);
        if (old?.sourceText === changed.sourceText) {
            continue;
        }
        const slot = next.get(id);
        const edited = old
            ? slot && withRunEdits(slot, old, changed, paramResolver)
            : changed;
        if (edited) {
            next.set(id, edited);
            touched.add(id);
        } else {
            isStranded = true;
        }
    }
    const documentIds = [...after.values()]
        .sort((a, b) => a.order - b.order)
        .map(({ id }) => id);
    placeSlots(next, slots, documentIds, touched);
    return { isStranded, slots: next };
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
    const effective: QueuedRun[] = [];
    const stranded = new Set<string>();
    for (const run of runs) {
        const isSwitch = run.bufferPath !== bufferPath;
        const applied =
            isSwitch || !run.before
                ? { isStranded: false, slots: run.after }
                : applyRun(slots, run.before, run.after, paramResolver);
        if (isSwitch || !playsTheSame(slots, applied.slots)) {
            effective.push(run);
        }
        if (applied.isStranded) {
            stranded.add(run.senderId);
        }
        ({ bufferPath } = run);
        ({ slots } = applied);
    }
    return { bufferPath, runs: effective, slots, stranded };
}

/** Whether two sets of slots play the same. */
export function playsTheSame(a: CommittedSlots, b: CommittedSlots): boolean {
    return (
        a.size === b.size &&
        [...a].every(([id, slot]) => b.get(id)?.sourceText === slot.sourceText)
    );
}

/** `runs` with a control edit of buffer `path` in them, as in what plays. */
export function runsWithControl(
    runs: readonly QueuedRun[],
    path: string,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): QueuedRun[] {
    const edited = (slots: CommittedSlots) => {
        const registry = new SlotRegistry();
        registry.commit(slots);
        commitControlToRegistry(registry, intent, options);
        return registry.snapshots;
    };
    return runs.map((run) =>
        run.bufferPath === path
            ? {
                  ...run,
                  after: edited(run.after),
                  before: run.before && edited(run.before),
              }
            : run,
    );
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
