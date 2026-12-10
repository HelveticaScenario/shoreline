/**
 * The grid session: the `$grid`s of the playing patch as tabs, one selected,
 * each with a step model the grid's gestures edit. An edit is heard at once,
 * through `setModuleParam` on the `$grid`'s `$cycle`, and its steps string is
 * sent to the editor to write into the patch, which doesn't run.
 */
import type { PatchGraph } from '@modular/core';

import {
    gridPattern,
    type GridMode,
    type KitStepPattern,
    type StepPattern,
} from '../dsl/miniNotation/steps';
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

export interface GridSessionHost {
    setModuleParam(moduleId: string, moduleType: string, params: object): void;
    /** Makes a change to the playing patch, and makes it again after a run
     *  that was waiting to compile. */
    change(apply: () => void): void;
    /** The steps string the editor writes into the `$grid`'s call. */
    sendSteps(moduleId: string, text: string): void;
    sendSelected(moduleId: string | null): void;
}

interface Tab {
    id: string;
    mode: GridMode;
    stepsPerCycle: number;
    /** The `$cycle` params the patch applied, which an edit changes the pattern of. */
    params: Record<string, unknown>;
    steps: NoteSteps | KitSteps;
    /** Note mode: the key last pressed. */
    note: string | null;
    velocity: number;
}

export class GridSession {
    private tabs: Tab[] = [];
    private selectedId: string | null = null;

    constructor(private readonly host: GridSessionHost) {}

    get selected(): string | null {
        return this.selectedId;
    }

    /** The tab ids, in call order. */
    get tabIds(): string[] {
        return this.tabs.map(({ id }) => id);
    }

    /** The steps string of tab `id`. */
    stepsOf(id: string): string | undefined {
        return this.tabs.find((tab) => tab.id === id)?.steps.text;
    }

    /**
     * Read the tabs from a patch the engine took. A tab keeps its key and
     * velocity while its mode is unchanged, and its step model and what that
     * remembers while its steps and steps per cycle are too.
     */
    patchApplied(graph: PatchGraph): void {
        const previous = new Map(this.tabs.map((tab) => [tab.id, tab]));
        const oldIds = this.tabIds;
        this.tabs = graph.modules
            .filter(
                ({ id, moduleType }) =>
                    moduleType === '$cycle' && gridNumber(id) !== null,
            )
            .sort((a, b) => (gridNumber(a.id) ?? 0) - (gridNumber(b.id) ?? 0))
            .map(({ id, params }) => {
                const read = readTab(id, params as Record<string, unknown>);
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
        const ids = this.tabIds;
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

    /** The engine holds no patch any more. */
    clear(): void {
        this.tabs = [];
        this.setSelected(null);
    }

    select(id: string): void {
        if (this.tabIds.includes(id)) {
            this.setSelected(id);
        }
    }

    /** Apply `gesture` to the selected tab. */
    gesture(gesture: GridGesture): void {
        const tab = this.tabs.find(({ id }) => id === this.selectedId);
        if (!tab) {
            return;
        }
        const before = tab.steps.text;
        applyGesture(tab, gesture);
        const { id, steps } = tab;
        if (steps.text !== before) {
            this.reverted(id, steps.text);
            this.host.sendSteps(id, steps.text);
        }
    }

    /** The editor undid to `text`: play it, and edit from it, now and after a
     *  run that was waiting to compile. */
    reverted(id: string, text: string): void {
        this.host.change(() => {
            const tab = this.tabs.find((t) => t.id === id);
            if (!tab) {
                return;
            }
            if (tab.steps.text !== text) {
                tab.steps = stepsFor(tab.mode, text, tab.stepsPerCycle);
            }
            this.play(tab);
        });
    }

    /** Swap the tab's steps into its `$cycle`. A string the engine refuses
     *  stays unheard until it is fixed. */
    private play(tab: Tab): void {
        let pattern: unknown;
        try {
            pattern = gridPattern(tab.steps.text, tab.mode, tab.stepsPerCycle);
        } catch {
            return;
        }
        try {
            this.host.setModuleParam(tab.id, '$cycle', {
                ...tab.params,
                pattern,
            });
        } catch (error) {
            console.warn(`[grid] ${tab.id}: ${(error as Error).message}`);
        }
    }

    private setSelected(id: string | null): void {
        if (id !== this.selectedId) {
            this.selectedId = id;
            this.host.sendSelected(id);
        }
    }
}

function readTab(id: string, params: Record<string, unknown>): Tab {
    const pattern = params.pattern as StepPattern | KitStepPattern;
    const mode: GridMode = pattern.__kind === 'KitPattern' ? 'kit' : 'note';
    const steps = pattern.__kind === 'KitPattern' ? pattern.pattern : pattern;
    return {
        id,
        mode,
        note: null,
        params,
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
