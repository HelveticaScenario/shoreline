/**
 * The grid session: the `$grid`s of the playing patch as tabs, one selected,
 * each with a step model the grid's gestures edit. An edit is heard at once,
 * as a `setModuleParam` edit of the `$grid`'s `$cycle`, and its steps
 * string, scale and struct are sent to the editor to write into the patch,
 * which doesn't run. The engine applies the edit again over a patch still
 * compiling, so the session reads each patch's steps from the engine once it
 * plays.
 */
import { noteVoltages, type PatchGraph } from '@modular/core';

import {
    gridPattern,
    MAX_STEPS_PER_CYCLE,
    type GridMode,
    type GridPattern,
} from '../dsl/miniNotation/steps';
import { DEFAULT_KIT } from '../dsl/miniNotation/kit';
import type { GridGesture, LiveNote } from '../../shared/grid/gestures';
import { KEY_OCTAVES, MAX_STEPS } from '../../shared/grid/layout';
import type { GridTab, GridWrite } from '../../shared/grid/model';
import { noteName, spellsFlats } from '../../shared/grid/pitch';
import {
    DEFAULT_KEY,
    degreeOf,
    GRID_SCALES,
    keySpec,
    midiOfDegree,
    readKeySpec,
    type GridKey,
} from '../../shared/grid/scales';
import type { ParamOp } from '../../shared/paramOps';
import { KitSteps } from './kitSteps';
import { NoteSteps } from './noteSteps';
import { chordOf, tonesOf } from './chords';
import { FULL_VELOCITY } from './stepToken';
import { gridNumber } from '../../shared/dsl/gridId';

export type { GridGesture };

export interface GridSessionHost {
    setModuleParam(moduleId: string, moduleType: string, ops: ParamOp[]): void;
    /** The params, edits included, of each of `ids` in the patch that plays
     *  or that an update applying at once is about to play. */
    moduleParams(ids: string[]): Record<string, unknown>;
    /** The last update the engine applied, and the last queued update it
     *  cancelled. */
    updates(): { applied: number; cancelled: number };
    /** The steps string, scale and struct the editor writes into the
     *  `$grid`'s call. */
    sendSteps(moduleId: string, write: GridWrite): void;
    sendSelected(moduleId: string | null): void;
    /** Sound a key of the grid on the `$cycle` `moduleId`, from its press
     *  until its release. */
    playLiveNote(
        moduleId: string,
        key: number,
        kit: boolean,
        on: boolean,
    ): void;
}

interface Tab {
    id: string;
    mode: GridMode;
    /** Note mode: the notes a step can play together. */
    lanes: number;
    steps: NoteSteps | KitSteps;
    /** Note mode: the struct's steps, written into the call only while
     *  one of them plays. */
    struct: NoteSteps | null;
    key: GridKey;
    inKey: boolean;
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

    /** What tab `id` writes into its call. */
    writeOf(id: string): GridWrite | undefined {
        this.sync();
        const tab = this.tab(id);
        return tab && writeOf(tab);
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

    /** Start or stop a key played live on a tab. */
    playLive({ id, key, kit, on }: LiveNote): void {
        try {
            this.host.playLiveNote(id, key, kit, on);
        } catch (error) {
            console.warn(`[grid] ${id}: ${(error as Error).message}`);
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
        if (gesture.type === 'key') {
            this.rekey(tab, gesture);
            return;
        }
        const before = writeOf(tab);
        const tails = tailsOf(tab.steps).map((tail) => [...tail]);
        const structTail = [...(tab.struct?.tail ?? [])];
        const structText = tab.struct?.text ?? '';
        applyGesture(tab, gesture);
        // A gesture can change what the grid draws and leave the text as it
        // was, as a length given to an empty kit lane does.
        drawn.delete(tab.steps);
        const after = writeOf(tab);
        if (sameWrite(after, before)) {
            return;
        }
        if (this.play(tab, after, after.struct !== before.struct)) {
            this.host.sendSteps(tab.id, after);
        } else {
            tab.steps = stepsFor(tab.mode, before.steps, tails);
            if (tab.struct) {
                tab.struct = structFor(structText, before.steps);
                tab.struct.tail = structTail;
            }
        }
    }

    /**
     * Change a note-mode tab's key, and whether its steps are degrees of it.
     * Degrees stay degrees, so a new key or octave moves every step into it; steps
     * moving between notes and degrees are rewritten to sound as they did.
     * Chromatic steps keep their notes, so a new key only relights the pads.
     */
    private rekey(
        tab: Tab,
        {
            inKey = tab.inKey,
            root = tab.key.root,
            octave = tab.key.octave,
            scale = tab.key.scale,
        }: {
            inKey?: boolean;
            root?: number;
            octave?: number | null;
            scale?: string;
        },
    ): void {
        const key = keyOf(keySpec({ ...tab.key, octave, root, scale }));
        if (!key) {
            return;
        }
        if (!inKey && !tab.inKey) {
            tab.key = key;
            return;
        }
        const steps = stepsFor(tab.mode, tab.steps.text);
        if (steps instanceof NoteSteps && inKey !== tab.inKey) {
            steps.mapNotes(
                inKey
                    ? (note) => tonesOf(note).map((midi) => degreeOf(key, midi))
                    : (note) => {
                          const midi = midiOfDegree(tab.key, note);
                          return midi === null
                              ? [note]
                              : [noteName(midi, spellsWithFlats(tab.key))];
                      },
            );
        }
        const write = {
            ...writeOf(tab),
            scale: inKey ? keySpec(key) : null,
            steps: steps.text,
        };
        if (this.play(tab, write, true)) {
            Object.assign(tab, { inKey, key, steps });
            this.host.sendSteps(tab.id, writeOf(tab));
        }
    }

    /** The editor undid or redid a grid's edit back to `write`: play it, and
     *  edit from it. */
    reverted(id: string, write: GridWrite): void {
        this.sync();
        const tab = this.tab(id);
        const current = tab && writeOf(tab);
        if (!tab || !current || sameWrite(current, write)) {
            return;
        }
        const { scale, steps, struct } = write;
        const key = scale === null ? tab.key : keyOf(scale);
        const whole = scale !== current.scale || struct !== current.struct;
        if (key && this.play(tab, write, whole)) {
            Object.assign(tab, {
                inKey: scale !== null,
                key,
                steps: stepsFor(tab.mode, steps),
                struct: tab.struct && structFor(struct ?? '', steps),
            });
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
            const same =
                old.inKey === read.inKey &&
                squashed(old.steps.text) === squashed(read.steps.text);
            const sameStruct =
                squashed(writtenStruct(old) ?? '') ===
                squashed(writtenStruct(read) ?? '');
            return {
                ...read,
                // Chromatic steps keep the key the pads light.
                key: read.inKey ? read.key : old.key,
                steps: same ? old.steps : read.steps,
                struct: sameStruct ? old.struct : read.struct,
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

    /** Swap `write` into the tab's `$cycle`; the whole pattern when
     *  `whole`, as when the scale or struct changes. False when the engine
     *  would refuse it. */
    private play(tab: Tab, write: GridWrite, whole = false): boolean {
        let ops: ParamOp[];
        try {
            const pattern = gridPattern(write.steps, tab.mode, {
                scale: write.scale ?? undefined,
                struct: write.struct ?? undefined,
            });
            ops = whole
                ? [{ op: 'set', path: ['pattern'], value: pattern }]
                : stepOps(pattern);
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
function stepOps(pattern: GridPattern): ParamOp[] {
    const at = ['pattern'];
    let steps: GridPattern = pattern;
    while (steps.__kind !== 'StepPattern') {
        steps = steps.pattern;
        at.push('pattern');
    }
    return (['ast', 'source', 'all_spans', 'late'] as const).map((key) => ({
        op: 'set',
        path: [...at, key],
        value: steps[key] ?? null,
    }));
}

function readTab(id: string, params: Record<string, unknown>): Tab {
    const played = params.pattern as GridPattern;
    const struct =
        played.__kind === 'StructPattern' ? played.bool_pattern.source : '';
    const pattern = played.__kind === 'StructPattern' ? played.pattern : played;
    const mode: GridMode = pattern.__kind === 'KitPattern' ? 'kit' : 'note';
    const steps = pattern.__kind === 'StepPattern' ? pattern : pattern.pattern;
    const key = pattern.__kind === 'ScalePattern' ? keyOf(pattern.scale) : null;
    return {
        id,
        inKey: key !== null,
        key: key ?? DEFAULT_KEY,
        lanes: typeof params.lanes === 'number' ? params.lanes : 1,
        mode,
        steps: stepsFor(mode, steps.source),
        struct: mode === 'note' ? structFor(struct, steps.source) : null,
    };
}

/** The struct `source` writes; with none, a cycle of rests at the speed of
 *  `steps`, which play every step until one is turned on. */
function structFor(source: string, steps: string): NoteSteps {
    const struct = new NoteSteps(source);
    if (source.trim() === '') {
        struct.setStepsPerCycle(new NoteSteps(steps).stepsPerCycle);
    }
    return struct;
}

/** The key scale spec `spec` names, or null for one the grid can't read. */
function keyOf(spec: string): GridKey | null {
    const read = readKeySpec(spec);
    if (!read) {
        return null;
    }
    try {
        const semitones = noteVoltages(spec).map((v) => Math.round(v * 12));
        return {
            ...read,
            intervals: semitones.map((s) => s - semitones[0]),
        };
    } catch {
        return null;
    }
}

/** Whether notes in `key` are spelled with flats: in every key but those
 *  on a sharp root. */
function spellsWithFlats(key: GridKey): boolean {
    return !keySpec(key).includes('#');
}

function writeOf(tab: Tab): GridWrite {
    return {
        scale: tab.inKey ? keySpec(tab.key) : null,
        steps: tab.steps.text,
        struct: writtenStruct(tab),
    };
}

/** The struct a tab writes: none until one of its steps plays. */
function writtenStruct(tab: Tab): string | null {
    return tab.struct?.plays ? tab.struct.text : null;
}

function sameWrite(a: GridWrite, b: GridWrite): boolean {
    return a.steps === b.steps && a.scale === b.scale && a.struct === b.struct;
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

/** What a struct step plays. */
const STRUCT_HIT = 'x';

/** A loop index, where a gesture gives one. */
const isLoop = (n: unknown): boolean =>
    n === undefined || (Number.isInteger(n) && (n as number) >= 0);

const isStep = (n: unknown): n is number =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) < MAX_STEPS;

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
    if ('struct' in gesture && gesture.struct && (kit || 'lane' in gesture)) {
        return false;
    }
    switch (gesture.type) {
        case 'toggle':
            return isStep(gesture.step) && lane(gesture.lane);
        case 'notes':
            return (
                !kit &&
                gesture.notes.length <= tab.lanes &&
                gesture.notes.every((note) => typeof note === 'string') &&
                gesture.steps.every(isStep)
            );
        case 'tie':
            return !kit && isStep(gesture.from) && isStep(gesture.to);
        case 'length':
            return (
                Number.isInteger(gesture.length) &&
                gesture.length >= 1 &&
                gesture.length <= MAX_STEPS &&
                lane(gesture.lane)
            );
        case 'speed':
            return (
                Number.isInteger(gesture.stepsPerCycle) &&
                gesture.stepsPerCycle >= 1 &&
                gesture.stepsPerCycle <= MAX_STEPS_PER_CYCLE &&
                lane(gesture.lane)
            );
        case 'key':
            return (
                !kit &&
                (gesture.root === undefined ||
                    (Number.isInteger(gesture.root) &&
                        gesture.root >= 0 &&
                        gesture.root < 12)) &&
                (gesture.octave === undefined ||
                    KEY_OCTAVES.includes(gesture.octave)) &&
                (gesture.scale === undefined ||
                    (GRID_SCALES as readonly string[]).includes(
                        gesture.scale,
                    )) &&
                (gesture.inKey === undefined ||
                    typeof gesture.inKey === 'boolean')
            );
    }
}

/** Each step model's tab, while its steps are unchanged: frames read the
 *  tabs many times a second. A gesture clears its tab's. */
const drawn = new WeakMap<
    NoteSteps | KitSteps,
    { text: string; struct: string; tab: GridTab }
>();

function gridTabOf(tab: Tab): GridTab {
    const { steps } = tab;
    const cached = drawn.get(steps);
    const struct = tab.struct?.text ?? '';
    if (
        cached?.text === steps.text &&
        cached.struct === struct &&
        cached.tab.id === tab.id &&
        cached.tab.key === tab.key &&
        cached.tab.inKey === tab.inKey
    ) {
        return cached.tab;
    }
    const grid = readGridTab(tab);
    drawn.set(steps, { struct, tab: grid, text: steps.text });
    return grid;
}

function readGridTab(tab: Tab): GridTab {
    const { steps } = tab;
    return {
        flats: spellsFlats(steps.text),
        id: tab.id,
        inKey: tab.inKey,
        key: tab.key,
        lanes: tab.lanes,
        mode: tab.mode,
        stepsPerCycle: steps.stepsPerCycle,
        ...(steps instanceof KitSteps && { laneSpeeds: steps.laneSpeeds }),
        ghosts:
            steps instanceof KitSteps ? steps.gridGhosts : [steps.gridGhosts],
        voices:
            steps instanceof KitSteps ? steps.gridVoices : [steps.gridSteps],
        ...(tab.struct && {
            struct: {
                ghosts: tab.struct.gridGhosts,
                steps: tab.struct.gridSteps,
                stepsPerCycle: tab.struct.stepsPerCycle,
            },
        }),
    };
}

function applyGesture(tab: Tab, gesture: GridGesture): void {
    const { steps, struct } = tab;
    if ('struct' in gesture && gesture.struct && struct) {
        applyStructGesture(struct, gesture);
        return;
    }
    switch (gesture.type) {
        case 'toggle':
            if (steps instanceof KitSteps) {
                steps.toggle(
                    gesture.lane ?? 0,
                    gesture.step,
                    FULL_VELOCITY,
                    gesture.loop,
                );
            } else {
                steps.toggle(gesture.step, null, FULL_VELOCITY, gesture.loop);
            }
            return;
        case 'notes':
            if (steps instanceof NoteSteps) {
                const chord =
                    !tab.inKey &&
                    chordOf(
                        gesture.notes,
                        spellsFlats(`${steps.text} ${gesture.notes.join(' ')}`),
                    );
                steps.setNotes(
                    gesture.steps,
                    chord ? [chord] : gesture.notes,
                    FULL_VELOCITY,
                    gesture.loop,
                );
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
            return;
        case 'speed':
            if (steps instanceof KitSteps) {
                steps.setStepsPerCycle(gesture.stepsPerCycle, gesture.lane);
            } else {
                steps.setStepsPerCycle(gesture.stepsPerCycle);
            }
            return;
        case 'key':
    }
}

/** Apply a struct gesture to the struct's steps, which start at the
 *  sequence's speed. */
function applyStructGesture(struct: NoteSteps, gesture: GridGesture): void {
    switch (gesture.type) {
        case 'toggle':
            struct.toggle(
                gesture.step,
                STRUCT_HIT,
                FULL_VELOCITY,
                gesture.loop,
            );
            return;
        case 'length':
            struct.setLength(gesture.length);
            return;
        case 'speed':
            struct.setStepsPerCycle(gesture.stepsPerCycle);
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
