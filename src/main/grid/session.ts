/**
 * The grid session: the `$grid`s of the playing patch as tabs, one selected,
 * each with a step model the grid's gestures edit. An edit is heard at once,
 * as a `setModuleParam` edit of the `$grid`'s `$cycle`, and its steps string
 * is sent to the editor to write into the patch, which doesn't run. The engine
 * applies the edit again over a patch still compiling, so the session reads
 * each patch's steps from the engine once it plays.
 */
import type { PatchGraph } from '@modular/core';

import {
    gridPattern,
    type GridMode,
    type KitStepPattern,
    type StepPattern,
} from '../dsl/miniNotation/steps';
import { DEFAULT_KIT } from '../dsl/miniNotation/kit';
import type { ParamOp } from '../../shared/paramOps';
import { KitSteps } from './kitSteps';
import { NoteSteps } from './noteSteps';
import { FULL_VELOCITY } from './stepToken';
import { gridNumber } from '../../shared/dsl/gridId';

/** What a gesture on the selected tab does. */
export type GridGesture =
    /** Note mode: the key last pressed, which new steps take. */
    | { type: 'key'; note: string }
    /** The velocity new steps play at. */
    | { type: 'velocity'; velocity: number }
    /** Turn a step on or off: a note-mode step, or a step of a kit lane. */
    | { type: 'toggle'; step: number; lane?: number }
    /** Note mode: play `notes` together on each of `steps`. */
    | { type: 'notes'; steps: number[]; notes: string[] }
    /** Note mode: hold step `from` through step `to`. */
    | { type: 'tie'; from: number; to: number }
    /** The steps the sequence, or a kit lane, loops over. */
    | { type: 'length'; length: number; lane?: number };

/** The most steps a sequence or kit lane is made to loop over. */
export const MAX_GRID_STEPS = 256;

export interface GridSessionHost {
    setModuleParam(moduleId: string, moduleType: string, ops: ParamOp[]): void;
    /** The params, edits included, of each of `ids` in the patch that plays
     *  or that an update applying at once is about to play. */
    moduleParams(ids: string[]): Record<string, unknown>;
    /** The last update the engine applied, and the last queued update it
     *  cancelled. */
    updates(): { applied: number; cancelled: number };
    /** The steps string the editor writes into the `$grid`'s call. */
    sendSteps(moduleId: string, text: string): void;
    sendSelected(moduleId: string | null): void;
}

interface Tab {
    id: string;
    mode: GridMode;
    stepsPerCycle: number;
    /** Note mode: the notes a step can play together. */
    lanes: number;
    steps: NoteSteps | KitSteps;
    /** Note mode: the key last pressed. */
    note: string | null;
    velocity: number;
}

export class GridSession {
    private tabs: Tab[] = [];
    private selectedId: string | null = null;
    /** A patch the engine holds until a bar or a beat. */
    private queued: { graph: PatchGraph; updateId: number } | null = null;

    constructor(private readonly host: GridSessionHost) {}

    get selected(): string | null {
        this.sync();
        return this.selectedId;
    }

    /** The tab ids, in call order. */
    get tabIds(): string[] {
        this.sync();
        return this.ids();
    }

    /** The steps string of tab `id`. */
    stepsOf(id: string): string | undefined {
        this.sync();
        return this.tab(id)?.steps.text;
    }

    /**
     * The engine took `graph` as update `updateId`, which plays at once or,
     * when `waits`, at the next bar or beat. A patch that plays at once
     * replaces a queued one, as in the engine.
     */
    patchSubmitted(graph: PatchGraph, updateId: number, waits: boolean): void {
        if (waits) {
            this.queued = { graph, updateId };
            return;
        }
        this.queued = null;
        this.load(graph);
    }

    /** The engine holds no patch any more. */
    clear(): void {
        this.queued = null;
        this.tabs = [];
        this.setSelected(null);
    }

    select(id: string): void {
        this.sync();
        if (this.tab(id)) {
            this.setSelected(id);
        }
    }

    /** Apply `gesture` to the selected tab. A gesture the tab can't take, or
     *  steps the engine refuses, change nothing. */
    gesture(gesture: GridGesture): void {
        this.sync();
        const tab = this.selectedId === null ? null : this.tab(this.selectedId);
        if (!tab || !accepts(tab, gesture)) {
            return;
        }
        const before = tab.steps.text;
        applyGesture(tab, gesture);
        const text = tab.steps.text;
        if (text === before) {
            return;
        }
        if (this.play(tab, text)) {
            this.host.sendSteps(tab.id, text);
        } else {
            tab.steps = stepsFor(tab.mode, before, tab.stepsPerCycle);
        }
    }

    /** The editor undid or redid a grid's edit back to `text`: play it, and
     *  edit from it. */
    reverted(id: string, text: string): void {
        this.sync();
        const tab = this.tab(id);
        if (tab && tab.steps.text !== text && this.play(tab, text)) {
            tab.steps = stepsFor(tab.mode, text, tab.stepsPerCycle);
        }
    }

    private ids(): string[] {
        return this.tabs.map(({ id }) => id);
    }

    private tab(id: string): Tab | undefined {
        return this.tabs.find((tab) => tab.id === id);
    }

    /** Take the queued patch's tabs once it plays, and drop it once it is
     *  cancelled. */
    private sync(): void {
        if (!this.queued) {
            return;
        }
        const { applied, cancelled } = this.host.updates();
        const { graph, updateId } = this.queued;
        if (cancelled === updateId) {
            this.queued = null;
        } else if (applied >= updateId) {
            this.queued = null;
            this.load(graph);
        }
    }

    /**
     * Read the tabs of `graph`, which plays now, with the steps the engine
     * plays: the patch's own, or a grid's edit made while it compiled. A tab
     * keeps its key and velocity while its mode is unchanged, and its step
     * model and what that remembers while its steps and steps per cycle are
     * too.
     */
    private load(graph: PatchGraph): void {
        const previous = new Map(this.tabs.map((tab) => [tab.id, tab]));
        const oldIds = this.ids();
        const grids = graph.modules
            .filter(
                ({ id, moduleType }) =>
                    moduleType === '$cycle' && gridNumber(id) !== null,
            )
            .sort((a, b) => (gridNumber(a.id) ?? 0) - (gridNumber(b.id) ?? 0));
        const engine = this.host.moduleParams(grids.map(({ id }) => id));
        this.tabs = grids.map(({ id, params }) => {
            const read = readTab(
                id,
                (engine[id] ?? params) as Record<string, unknown>,
            );
            const old = previous.get(id);
            if (!old || old.mode !== read.mode) {
                return read;
            }
            const same =
                old.stepsPerCycle === read.stepsPerCycle &&
                old.steps.text === read.steps.text;
            return {
                ...read,
                note: old.note,
                steps: same ? old.steps : read.steps,
                velocity: old.velocity,
            };
        });
        const ids = this.ids();
        if (this.selectedId !== null && ids.includes(this.selectedId)) {
            return;
        }
        const was =
            this.selectedId === null ? -1 : oldIds.indexOf(this.selectedId);
        const next =
            ids.length === 0
                ? null
                : ids[Math.min(Math.max(was, 0), ids.length - 1)];
        this.setSelected(next);
    }

    /** Swap `text` into the tab's `$cycle`. False when the engine would
     *  refuse it. */
    private play(tab: Tab, text: string): boolean {
        let ops: ParamOp[];
        try {
            ops = stepOps(gridPattern(text, tab.mode, tab.stepsPerCycle));
        } catch {
            return false;
        }
        try {
            this.host.setModuleParam(tab.id, '$cycle', ops);
            return true;
        } catch (error) {
            console.warn(`[grid] ${tab.id}: ${(error as Error).message}`);
            return false;
        }
    }

    private setSelected(id: string | null): void {
        if (id !== this.selectedId) {
            this.selectedId = id;
            this.host.sendSelected(id);
        }
    }
}

/**
 * The edit that plays new steps. It sets only the fields of the steps, at
 * their place in the payload of its mode, so over a patch that changed the
 * `$grid`'s mode it plays nothing, and the patch's steps per cycle stand.
 */
function stepOps(pattern: StepPattern | KitStepPattern): ParamOp[] {
    const [steps, at] =
        pattern.__kind === 'KitPattern'
            ? [pattern.pattern, ['pattern', 'pattern']]
            : [pattern, ['pattern']];
    return (['ast', 'source', 'all_spans'] as const).map((key) => ({
        op: 'set',
        path: [...at, key],
        value: steps[key],
    }));
}

function readTab(id: string, params: Record<string, unknown>): Tab {
    const pattern = params.pattern as StepPattern | KitStepPattern;
    const mode: GridMode = pattern.__kind === 'KitPattern' ? 'kit' : 'note';
    const steps = pattern.__kind === 'KitPattern' ? pattern.pattern : pattern;
    return {
        id,
        lanes: typeof params.lanes === 'number' ? params.lanes : 1,
        mode,
        note: null,
        steps: stepsFor(mode, steps.source, steps.steps_per_cycle),
        stepsPerCycle: steps.steps_per_cycle,
        velocity: FULL_VELOCITY,
    };
}

function stepsFor(
    mode: GridMode,
    source: string,
    stepsPerCycle: number,
): NoteSteps | KitSteps {
    return mode === 'kit'
        ? new KitSteps(source, stepsPerCycle)
        : new NoteSteps(source, stepsPerCycle);
}

const isStep = (n: unknown): n is number =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) < MAX_GRID_STEPS;

/** Whether `gesture` is one the tab can take, within its lanes and steps. */
function accepts(tab: Tab, gesture: GridGesture): boolean {
    const kit = tab.mode === 'kit';
    const lane = (l: number | undefined) =>
        kit
            ? Number.isInteger(l ?? 0) &&
              (l ?? 0) >= 0 &&
              (l ?? 0) < DEFAULT_KIT.length
            : l === undefined;
    switch (gesture.type) {
        case 'key':
            return !kit && typeof gesture.note === 'string';
        case 'velocity':
            return (
                Number.isFinite(gesture.velocity) &&
                gesture.velocity >= 0 &&
                gesture.velocity <= FULL_VELOCITY
            );
        case 'toggle':
            return isStep(gesture.step) && lane(gesture.lane);
        case 'notes':
            return (
                !kit &&
                gesture.notes.length > 0 &&
                gesture.notes.length <= tab.lanes &&
                gesture.steps.every(isStep)
            );
        case 'tie':
            return !kit && isStep(gesture.from) && isStep(gesture.to);
        case 'length':
            return (
                Number.isInteger(gesture.length) &&
                gesture.length >= 1 &&
                gesture.length <= MAX_GRID_STEPS &&
                lane(gesture.lane)
            );
    }
}

function applyGesture(tab: Tab, gesture: GridGesture): void {
    const { steps } = tab;
    switch (gesture.type) {
        case 'key':
            tab.note = gesture.note;
            return;
        case 'velocity':
            tab.velocity = gesture.velocity;
            return;
        case 'toggle':
            if (steps instanceof KitSteps) {
                steps.toggle(gesture.lane ?? 0, gesture.step, tab.velocity);
            } else {
                steps.toggle(gesture.step, tab.note, tab.velocity);
            }
            return;
        case 'notes':
            if (steps instanceof NoteSteps) {
                steps.setNotes(gesture.steps, gesture.notes, tab.velocity);
            }
            return;
        case 'tie':
            if (steps instanceof NoteSteps) {
                steps.tie(gesture.from, gesture.to);
            }
            return;
        case 'length':
            if (steps instanceof KitSteps) {
                steps.setLaneLength(gesture.lane ?? 0, gesture.length);
            } else {
                steps.setLength(gesture.length);
            }
    }
}
