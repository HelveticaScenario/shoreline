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
import type { GridGesture, StepParam } from '../../shared/grid/gestures';
import type { GridTab } from '../../shared/grid/model';
import { spellsFlats } from '../../shared/grid/pitch';
import type { ParamOp } from '../../shared/paramOps';
import { KitSteps } from './kitSteps';
import { NoteSteps } from './noteSteps';
import { chordOf } from './chords';
import { inLines, stepsPerLine } from './stepLayout';
import { FULL_VELOCITY } from './stepToken';
import { gridNumber } from '../../shared/dsl/gridId';

export type { GridGesture };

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

    /** Each tab as the grid's views draw it, in call order. */
    get gridTabs(): GridTab[] {
        this.sync();
        return this.tabs.map(gridTabOf);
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
        const tails = tailsOf(tab.steps);
        applyGesture(tab, gesture);
        let text = tab.steps.text;
        if (text === before) {
            return;
        }
        const lines = inLines(text, stepsPerLine(tab.steps.stepsPerCycle));
        if (lines !== text) {
            tab.steps = stepsFor(tab.mode, lines, tailsOf(tab.steps));
            text = lines;
        }
        if (this.play(tab, text)) {
            this.host.sendSteps(tab.id, text);
        } else {
            tab.steps = stepsFor(tab.mode, before, tails);
        }
    }

    /** The editor undid or redid a grid's edit back to `text`: play it, and
     *  edit from it. */
    reverted(id: string, text: string): void {
        this.sync();
        const tab = this.tab(id);
        if (tab && tab.steps.text !== text && this.play(tab, text)) {
            tab.steps = stepsFor(tab.mode, text);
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
            // The editor indents what the grid writes, so only the steps, not
            // their layout, tell a hand edit apart.
            const same = squashed(old.steps.text) === squashed(read.steps.text);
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
            ops = stepOps(gridPattern(text, tab.mode));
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
        steps: stepsFor(mode, steps.source),
        velocity: FULL_VELOCITY,
    };
}

/** The steps `source` writes, bringing back `tails` (from `tailsOf`) when
 *  lengthened. */
function stepsFor(
    mode: GridMode,
    source: string,
    tails: string[][] = [],
): NoteSteps | KitSteps {
    const steps = mode === 'kit' ? new KitSteps(source) : new NoteSteps(source);
    if (steps instanceof KitSteps) {
        tails.forEach((tail, lane) => (steps.tails[lane] = [...tail]));
    } else {
        steps.tail = [...(tails[0] ?? [])];
    }
    return steps;
}

/** A loop index, where a gesture gives one. */
const isLoop = (n: unknown): boolean =>
    n === undefined || (Number.isInteger(n) && (n as number) >= 0);

const isStep = (n: unknown): n is number =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) < MAX_GRID_STEPS;

/** Whether `gesture` is one the tab can take, within its lanes and steps. */
function accepts(tab: Tab, gesture: GridGesture): boolean {
    if ('loop' in gesture && !isLoop(gesture.loop)) {
        return false;
    }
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
        case 'param':
            return (
                isStep(gesture.step) &&
                lane(gesture.lane) &&
                (gesture.value === null ||
                    paramInRange(gesture.param, gesture.value))
            );
        case 'paste':
            return (
                isStep(gesture.from) &&
                isStep(gesture.to) &&
                lane(gesture.lane) &&
                lane(gesture.fromLane)
            );
        case 'pastePage':
            return (
                isStep(gesture.from) &&
                isStep(gesture.to) &&
                Number.isInteger(gesture.count) &&
                gesture.count >= 1 &&
                gesture.to + gesture.count <= MAX_GRID_STEPS &&
                gesture.from + gesture.count <= MAX_GRID_STEPS
            );
        case 'loops':
            return (
                isStep(gesture.step) &&
                lane(gesture.lane) &&
                Number.isInteger(gesture.count) &&
                gesture.count >= 1 &&
                gesture.count <= MAX_LOOPS
            );
    }
}

/** The most steps a `<…>` step is made to play in turn. */
const MAX_LOOPS = 8;

function paramInRange(param: StepParam, value: number): boolean {
    if (param === 'ratchet') {
        return [1, 2, 3, 4].includes(value);
    }
    const top = param === 'velocity' ? FULL_VELOCITY : 1;
    return Number.isFinite(value) && value > 0 && value <= top;
}

/** Each step model's tab, while its steps are unchanged: frames read the
 *  tabs many times a second. */
const drawn = new WeakMap<
    NoteSteps | KitSteps,
    { text: string; tab: GridTab }
>();

function gridTabOf(tab: Tab): GridTab {
    const { steps } = tab;
    const cached = drawn.get(steps);
    if (cached?.text === steps.text && cached.tab.id === tab.id) {
        return cached.tab;
    }
    const grid = readGridTab(tab);
    drawn.set(steps, { tab: grid, text: steps.text });
    return grid;
}

function readGridTab(tab: Tab): GridTab {
    const { steps } = tab;
    return {
        flats: spellsFlats(steps.text),
        id: tab.id,
        lanes: tab.lanes,
        mode: tab.mode,
        stepsPerCycle: steps.stepsPerCycle,
        ghosts:
            steps instanceof KitSteps ? steps.gridGhosts : [steps.gridGhosts],
        voices:
            steps instanceof KitSteps ? steps.gridVoices : [steps.gridSteps],
    };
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
                steps.toggle(
                    gesture.lane ?? 0,
                    gesture.step,
                    tab.velocity,
                    gesture.loop,
                );
            } else {
                steps.toggle(
                    gesture.step,
                    tab.note,
                    tab.velocity,
                    gesture.loop,
                );
            }
            return;
        case 'notes':
            if (steps instanceof NoteSteps) {
                const chord = chordOf(
                    gesture.notes,
                    spellsFlats(`${steps.text} ${gesture.notes.join(' ')}`),
                );
                steps.setNotes(
                    gesture.steps,
                    chord ? [chord] : gesture.notes,
                    tab.velocity,
                    gesture.loop,
                );
            }
            return;
        case 'param':
            if (steps instanceof KitSteps) {
                steps.setParam(
                    gesture.lane ?? 0,
                    gesture.step,
                    gesture.param,
                    gesture.value,
                    gesture.loop,
                );
            } else {
                steps.setParam(
                    gesture.step,
                    gesture.param,
                    gesture.value,
                    gesture.loop,
                );
            }
            return;
        case 'paste':
            if (steps instanceof KitSteps) {
                steps.paste(
                    gesture.fromLane ?? 0,
                    gesture.from,
                    gesture.lane ?? 0,
                    gesture.to,
                );
            } else {
                steps.paste(gesture.from, gesture.to);
            }
            return;
        case 'pastePage':
            steps.pastePage(gesture.from, gesture.to, gesture.count);
            return;
        case 'loops':
            if (steps instanceof KitSteps) {
                steps.setLoops(gesture.lane ?? 0, gesture.step, gesture.count);
            } else {
                steps.setLoops(gesture.step, gesture.count);
            }
            return;
        case 'tie':
            if (steps instanceof NoteSteps) {
                steps.tie(gesture.from, gesture.to, tab.note, tab.velocity);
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

/** Each lane's dropped steps, as `stepsFor` takes them. */
function tailsOf(steps: NoteSteps | KitSteps): string[][] {
    return steps instanceof KitSteps ? steps.tails : [steps.tail];
}

/** `text` with each run of whitespace one space. */
function squashed(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}
