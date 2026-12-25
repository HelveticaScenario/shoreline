import type { QueuedTrigger } from '@modular/core';
import {
    diffSlotFacets,
    facetsConflict,
    type FacetParamResolver,
} from '@shoreline/lang';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { SlotRegistry, type CommittedSlot } from '../dsl/slotRegistry';
import { placeSlots } from '../dsl/slots/slotOrder';
import {
    commitControl,
    commitControlToRegistry,
    type ControlEdit,
} from './hostCommittedControl';
import { spliceAllowedFacets } from './hostRunScope';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

export type CommittedSlots = ReadonlyMap<string, CommittedSlot>;

const NO_SLOTS: ReadonlySet<string> = new Set();

/** One performer's update waiting for its bar, by what it changed. */
export interface QueuedRun {
    readonly senderId: string;
    readonly trigger: QueuedTrigger;
    readonly bufferPath: string;
    /** Null when it plays its buffer whole, over nothing that played of it. */
    readonly before: CommittedSlots | null;
    readonly after: CommittedSlots;
}

/** What the engines play once a run or a stop has landed. */
export interface PlayingState {
    /** Null while nothing plays. */
    readonly bufferPath: string | null;
    /** The slots that play. */
    readonly registry: SlotRegistry;
    readonly clock: SessionClockState;
    /** The command that made it play, or stop. */
    lastPlayback: SessionPlaybackCommand | null;
}

/** The runs one queued update holds, and what plays until it lands. */
export interface QueuedUpdate {
    readonly playing: PlayingState;
    runs: readonly QueuedRun[];
}

/** What plays after some runs. */
export interface ReplayedRuns {
    readonly bufferPath: string | null;
    readonly slots: CommittedSlots;
    /** The runs that change something there, without what was stranded. */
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

/**
 * `slots` with what a run added, changed and removed, and which of its changes
 * are stranded: they have nothing to apply to there.
 */
function applyRun(
    slots: CommittedSlots,
    before: CommittedSlots,
    after: CommittedSlots,
    paramResolver: FacetParamResolver | undefined,
): { slots: CommittedSlots; stranded: ReadonlySet<string> } {
    const next = new Map(slots);
    const touched = new Set<string>();
    const stranded = new Set<string>();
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
            stranded.add(id);
        }
    }
    const documentIds = [...after.values()]
        .sort((a, b) => a.order - b.order)
        .map(({ id }) => id);
    placeSlots(next, slots, documentIds, touched);
    return { slots: next, stranded };
}

/** `run` without its changes to the slots in `ids`. */
function withoutChangesTo(ids: ReadonlySet<string>, run: QueuedRun): QueuedRun {
    const before = run.before && new Map(run.before);
    for (const id of ids) {
        before?.set(id, run.after.get(id)!);
    }
    return { ...run, before };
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
                ? { slots: run.after, stranded: NO_SLOTS }
                : applyRun(slots, run.before, run.after, paramResolver);
        if (isSwitch || !playsTheSame(slots, applied.slots)) {
            effective.push(withoutChangesTo(applied.stranded, run));
        }
        if (applied.stranded.size > 0) {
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

/** `runs` with a control edit in them, as in what plays. */
export function runsWithControl(
    runs: readonly QueuedRun[],
    { intent, options, path }: ControlEdit,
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

export function nothingPlaying(
    clock: SessionClockState,
    lastPlayback: SessionPlaybackCommand | null,
): PlayingState {
    return {
        bufferPath: null,
        clock,
        lastPlayback,
        registry: new SlotRegistry(),
    };
}

/** `playing` with its buffer carried along by a rename. */
export function remapPlaying(
    playing: PlayingState,
    oldPath: string,
    newPath: string,
): PlayingState {
    const { lastPlayback } = playing;
    if (playing.bufferPath === null || lastPlayback?.kind !== 'run') {
        return playing;
    }
    const bufferPath = remapPath(playing.bufferPath, oldPath, newPath);
    return {
        ...playing,
        bufferPath,
        lastPlayback: { ...lastPlayback, bufferPath },
    };
}

/** `playing`, or nothing when its buffer is at or under `path`. */
export function withoutPath(playing: PlayingState, path: string): PlayingState {
    return playing.bufferPath !== null &&
        matchesOrUnder(playing.bufferPath, path)
        ? nothingPlaying(playing.clock, null)
        : playing;
}

/** Commits a control edit into `playing`; returns whether that changed it. */
export function commitControlTo(
    playing: PlayingState,
    edit: ControlEdit,
): boolean {
    const { bufferPath, lastPlayback, registry } = playing;
    if (bufferPath !== edit.path || lastPlayback?.kind !== 'run') {
        return false;
    }
    const source = commitControl(registry, lastPlayback.source, edit);
    if (source === null) {
        return false;
    }
    playing.lastPlayback = { ...lastPlayback, source };
    return true;
}
