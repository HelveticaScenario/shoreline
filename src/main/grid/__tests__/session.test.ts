import type { PatchGraph } from '@modular/core';
import { describe, expect, test } from 'vitest';

import type { ParamOp } from '../../../shared/paramOps';
import { execPatch } from '../../dsl/__tests__/patchQueries';
import type { GridWrite } from '../../../shared/grid/model';
import { GridSession, type GridGesture } from '../session';

type Params = Record<string, unknown>;

/** `params` with each `set` of `ops` applied, as the engine applies an edit. */
function withOps(params: Params, ops: ParamOp[]): Params {
    const edited = structuredClone(params);
    for (const op of ops) {
        if (op.op !== 'set') continue;
        const keys = [...op.path];
        const last = keys.pop()!;
        let at: unknown = edited;
        for (const key of keys) {
            at = (at as Record<string | number, unknown> | undefined)?.[key];
        }
        if (typeof at === 'object' && at !== null) {
            (at as Record<string | number, unknown>)[last] = op.value;
        }
    }
    return edited;
}

/**
 * A session over a stand-in engine: edits change the params of the patch that
 * plays, and those made while a patch compiles are applied over it when it
 * arrives. A patch that waits plays once `applyQueued` runs.
 */
function harness(patch: string) {
    const calls = {
        ops: [] as [string, string, ParamOp[]][],
        selected: [] as (string | null)[],
        steps: [] as [string, string][],
        writes: [] as [string, GridWrite][],
    };
    let playing = new Map<string, Params>();
    let compiling: [string, ParamOp[]][] | null = null;
    let queued: { graph: PatchGraph; updateId: number } | null = null;
    const updates = { applied: 0, cancelled: 0 };
    let nextId = 0;
    const engine = { refuses: false };
    const session = new GridSession({
        moduleParams: (ids) =>
            Object.fromEntries(
                ids.flatMap((id) =>
                    playing.has(id) ? [[id, playing.get(id)]] : [],
                ),
            ),
        sendSelected: (id) => calls.selected.push(id),
        sendSteps: (id, write) => {
            calls.steps.push([id, write.steps]);
            calls.writes.push([id, write]);
        },
        playLiveNote: () => {},
        setModuleParam: (id, type, ops) => {
            const params = playing.get(id);
            if (!params || engine.refuses) throw new Error(`refused ${id}`);
            calls.ops.push([id, type, ops]);
            playing.set(id, withOps(params, ops));
            compiling?.push([id, ops]);
        },
        updates: () => updates,
    });
    const play = (graph: PatchGraph) => {
        playing = new Map(graph.modules.map((m) => [m.id, m.params as Params]));
    };
    /** Run `source`, while `during` happens as it compiles. */
    const run = (
        source: string,
        {
            during,
            waits = false,
        }: { during?: () => void; waits?: boolean } = {},
    ) => {
        compiling = [];
        during?.();
        const graph = execPatch(source);
        const engineGraph = structuredClone(graph);
        for (const [id, ops] of compiling) {
            const module = engineGraph.modules.find((m) => m.id === id);
            if (module) module.params = withOps(module.params as Params, ops);
        }
        compiling = null;
        const updateId = ++nextId;
        if (waits) {
            queued = { graph: engineGraph, updateId };
        } else {
            queued = null;
            play(engineGraph);
        }
        session.patchSubmitted(graph, updateId, waits);
    };
    const applyQueued = () => {
        play(queued!.graph);
        updates.applied = queued!.updateId;
        queued = null;
    };
    const cancelQueued = () => {
        updates.cancelled = queued!.updateId;
        queued = null;
    };
    /** The pattern the engine plays for `id`. */
    const pattern = (id = '$grid-1') =>
        playing.get(id)!.pattern as Record<string, unknown>;
    /** The steps the engine plays for `id`. */
    const heard = (id = '$grid-1') => {
        const played = playing.get(id)!.pattern as {
            source?: string;
            pattern?: { source: string };
        };
        return played.pattern?.source ?? played.source;
    };
    run(patch);
    return {
        applyQueued,
        calls,
        cancelQueued,
        engine,
        heard,
        pattern,
        run,
        session,
    };
}

describe('the grid session', () => {
    test('has a tab per $grid in call order, the first selected', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3>*16'))\nb: $sine($grid())\nconst d = $grid('', { mode: 'kit' })",
        );
        expect(session.tabIds).toEqual(['$grid-1', '$grid-2', '$grid-3']);
        expect(calls.selected).toEqual(['$grid-1']);
    });

    test('a tie from an empty step plays the note to its left through', () => {
        const { calls, session } = harness("a: $sine($grid('<c3 - - ->*16'))");
        session.gesture({ from: 1, to: 3, type: 'tie' });
        expect(calls.steps.map(([, text]) => text)).toEqual(['<c3 c3 _ _>*16']);
    });

    test('a press plays the new steps and sends them to the editor', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c3 - - ->*16', { lanes: 2 }))",
        );
        const gestures: GridGesture[] = [
            { notes: ['e3'], steps: [2], type: 'notes' },
            { notes: ['c3', 'd3'], steps: [0], type: 'notes' },
            { from: 2, to: 3, type: 'tie' },
        ];
        gestures.forEach((g) => session.gesture(g));
        expect(calls.steps.map(([, text]) => text)).toEqual([
            '<c3 - e3 ->*16',
            '<[c3,d3] - e3 ->*16',
            '<[c3,d3] - e3 _>*16',
        ]);
        expect(heard()).toBe('<[c3,d3] - e3 _>*16');
        // An edit sets only the steps, never the lanes or the cables.
        const [id, type, ops] = calls.ops.at(-1)!;
        expect([id, type]).toEqual(['$grid-1', '$cycle']);
        expect(ops.map((op) => op.path)).toEqual([
            ['pattern', 'ast'],
            ['pattern', 'source'],
            ['pattern', 'all_spans'],
            ['pattern', 'late'],
        ]);
        // What the grid wrote runs as a patch too.
        execPatch(
            `a: $sine($grid('${session.stepsOf('$grid-1')}', { lanes: 2 }))`,
        );
    });

    test('a kit press writes the lane’s voice', () => {
        const { calls, heard, session } = harness(
            "const d = $grid('<bd - - ->*4', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        session.gesture({ lane: 1, step: 2, type: 'toggle' });
        const laid = '\n  <\n    bd - -  -,\n    -  - sd -\n  >*4\n';
        expect(calls.steps).toEqual([['$grid-1', laid]]);
        expect(heard()).toBe(laid);
    });

    test('a kit on one line is written a lane to a line', () => {
        const { calls, session } = harness(
            "const d = $grid('<bd - - -, - - sd ->*4', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        session.gesture({ lane: 0, step: 2, type: 'toggle' });
        expect(calls.steps).toEqual([
            ['$grid-1', '\n  <\n    bd - bd -,\n    -  - sd -\n  >*4\n'],
        ]);
    });

    test('an edit that changes nothing sends nothing', () => {
        const { calls, session } = harness("a: $sine($grid('<c3>*16'))");
        session.gesture({ length: 1, type: 'length' });
        expect(calls.steps).toEqual([]);
        expect(calls.ops).toEqual([]);
    });

    test('a gesture outside the tab’s lanes or steps changes nothing', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c3 - - ->*16', { lanes: 2 }))",
        );
        const refused: GridGesture[] = [
            { notes: ['c3', 'e3', 'g3'], steps: [0], type: 'notes' },
            { notes: ['c3'], steps: [-1], type: 'notes' },
            { length: 0, type: 'length' },
            { lane: 2, step: 0, type: 'toggle' },
            { step: 1.5, type: 'toggle' },
            { step: 32, type: 'toggle' },
            { length: 33, type: 'length' },
            { root: 12, type: 'key' },
            { scale: 'nope', type: 'key' },
        ];
        refused.forEach((g) => session.gesture(g));
        expect(calls.steps).toEqual([]);
        expect(heard()).toBe('<c3 - - ->*16');
    });

    test('steps the engine refuses are neither played nor written', () => {
        const { calls, engine, heard, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        engine.refuses = true;
        session.gesture({ step: 1, type: 'toggle' });
        expect(calls.steps).toEqual([]);
        expect(session.stepsOf('$grid-1')).toBe('<c3 - - ->*16');
        engine.refuses = false;
        session.gesture({ notes: ['e3'], steps: [2], type: 'notes' });
        expect(heard()).toBe('<c3 - e3 ->*16');
    });

    test('an undo in the editor plays the reverted steps', () => {
        const { heard, session } = harness("a: $sine($grid('<c3 ->*16'))");
        session.gesture({ step: 1, type: 'toggle' });
        session.reverted('$grid-1', {
            scale: null,
            steps: '<c3 ->*16',
            struct: null,
        });
        expect(heard()).toBe('<c3 ->*16');
        expect(session.stepsOf('$grid-1')).toBe('<c3 ->*16');
    });

    test('an undo to steps the engine refuses keeps what plays', () => {
        const { heard, session } = harness("a: $sine($grid('<c3 ->*16'))");
        session.reverted('$grid-1', {
            scale: null,
            steps: '<c3 . e3>*16',
            struct: null,
        });
        expect(heard()).toBe('<c3 ->*16');
        expect(session.stepsOf('$grid-1')).toBe('<c3 ->*16');
    });

    test('a press while a run compiles is heard after it', () => {
        const { heard, run, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        run("a: $sine($grid('<c3 - - ->*16', { lanes: 2 }))", {
            during: () =>
                session.gesture({ notes: ['e3'], steps: [2], type: 'notes' }),
        });
        expect(heard()).toBe('<c3 - e3 ->*16');
        session.gesture({ step: 3, type: 'toggle' });
        expect(session.stepsOf('$grid-1')).toBe('<c3 - e3 e3>*16');
    });

    test('a press while a run changes the mode leaves the run’s steps', () => {
        const { heard, run, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        run("const d = $grid('<bd - - ->*16', { mode: 'kit' })", {
            during: () => session.gesture({ step: 2, type: 'toggle' }),
        });
        expect(heard()).toBe('<bd - - ->*16');
        session.gesture({ lane: 0, step: 1, type: 'toggle' });
        expect(heard()).toBe('<bd bd - ->*16');
    });

    test('a queued run takes over the tabs once it plays', () => {
        const { applyQueued, heard, run, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        run("a: $sine($grid('<e3 - - ->*16'))\nb: $sine($grid('<g3>*16'))", {
            waits: true,
        });
        expect(session.tabIds).toEqual(['$grid-1']);
        session.gesture({ step: 1, type: 'toggle' });
        expect(session.stepsOf('$grid-1')).toBe('<c3 c3 - ->*16');
        applyQueued();
        expect(session.tabIds).toEqual(['$grid-1', '$grid-2']);
        expect(session.stepsOf('$grid-1')).toBe('<e3 - - ->*16');
        expect(heard()).toBe('<e3 - - ->*16');
    });

    test('a cancelled queued run leaves the tabs of the patch that plays', () => {
        const { cancelQueued, run, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        run("b: $sine($grid('<g3>*16'))\nc: $sine($grid('<a3>*16'))", {
            waits: true,
        });
        cancelQueued();
        expect(session.tabIds).toEqual(['$grid-1']);
        session.gesture({ step: 1, type: 'toggle' });
        expect(session.stepsOf('$grid-1')).toBe('<c3 c3 - ->*16');
    });

    test('a run keeps the selection, or moves it to the nearest tab', () => {
        const three =
            "a: $sine($grid('<c3>*16'))\nb: $sine($grid('<e3>*16'))\nc: $sine($grid('<g3>*16'))";
        const { calls, run, session } = harness(three);
        session.select('$grid-3');
        run(three);
        run("a: $sine($grid('<c3>*16'))");
        run('a: $sine(1)');
        expect(calls.selected).toEqual(['$grid-1', '$grid-3', '$grid-1', null]);
    });

    test('a run keeps what a tab remembers while its steps are unchanged', () => {
        const { calls, run, session } = harness(
            "a: $sine($grid('<c3 e3>*16'))",
        );
        session.gesture({ step: 1, type: 'toggle' });
        run("a: $sine($grid('<c3 ->*16'))");
        session.gesture({ step: 1, type: 'toggle' });
        expect(calls.steps.at(-1)![1]).toBe('<c3 e3>*16');
    });
    test('a kit gesture out of the kit’s lanes changes nothing', () => {
        const { calls, session } = harness(
            "const d = $grid('<bd - - ->*4', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        session.gesture({ lane: 16, step: 0, type: 'toggle' });
        session.gesture({ lane: -1, step: 0, type: 'toggle' });
        session.gesture({ root: 2, type: 'key' });
        expect(calls.steps).toEqual([]);
        session.gesture({ lane: 0, step: 1, type: 'toggle' });
        expect(calls.steps.at(-1)![1]).toBe('<bd bd - ->*4');
    });
});

describe('the grid session’s chords and ghosts', () => {
    const texts = (calls: { steps: [string, string][] }) =>
        calls.steps.map(([, text]) => text);

    test('notes that make a chord are written as its symbol', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3 - - ->*16', { lanes: 4 }))",
        );
        session.gesture({
            loop: 0,
            notes: ['e3', 'g3', 'c4'],
            steps: [1],
            type: 'notes',
        });
        session.gesture({
            loop: 0,
            notes: ['c3', 'd3', 'f#3'],
            steps: [2],
            type: 'notes',
        });
        expect(texts(calls)).toEqual([
            '<c3 c3:M^1 - ->*16',
            '<c3 c3:M^1 [c3,d3,f#3] ->*16',
        ]);
    });

    test('two notes a fifth apart are a power chord', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3 - - ->*16', { lanes: 2 }))",
        );
        session.gesture({
            loop: 0,
            notes: ['eb3', 'bb3'],
            steps: [0],
            type: 'notes',
        });
        expect(texts(calls)).toEqual(['<eb3:5 - - ->*16']);
    });

    test('a chord step shows each of its notes', () => {
        const { session } = harness(
            "a: $sine($grid('<eb3:m7 ->*16', { lanes: 4 }))",
        );
        expect(session.gridTabs[0].voices[0]?.[0]).toMatchObject({
            notes: ['eb3', 'gb3', 'bb3', 'db4'],
        });
    });

    test('no notes rest the held steps', () => {
        const { calls, session } = harness("a: $sine($grid('<c3 e3 - ->*16'))");
        session.gesture({ loop: 0, notes: [], steps: [0], type: 'notes' });
        expect(texts(calls)).toEqual(['<- e3 - ->*16']);
    });

    test('steps a shortening drops show past the length, and come back', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3 - e3 g3>*16'))",
        );
        session.gesture({ length: 2, type: 'length' });
        expect(session.gridTabs[0].ghosts[0]).toMatchObject([
            { kind: 'played', notes: ['e3'] },
            { kind: 'played', notes: ['g3'] },
        ]);
        session.gesture({ length: 4, type: 'length' });
        expect(texts(calls)).toEqual(['<c3 ->*16', '<c3 - e3 g3>*16']);
        expect(session.gridTabs[0].ghosts[0]).toEqual([]);
    });

    test('a kit lane keeps the hits a shortening drops', () => {
        const { session } = harness(
            "const d = $grid('<bd - bd ->*16', { mode: 'kit' })",
        );
        session.gesture({ lane: 0, length: 2, type: 'length' });
        expect(session.gridTabs[0].ghosts[0]).toMatchObject([
            { kind: 'played', notes: ['bd'] },
            { kind: 'rest' },
        ]);
    });

    test('an empty kit lane takes a length, which its first hit plays', () => {
        const { heard, session } = harness(
            "const d = $grid('<bd - bd ->*16', { mode: 'kit' })",
        );
        expect(session.gridTabs[0].voices[1]).toBeNull();
        session.gesture({ lane: 1, length: 3, type: 'length' });
        expect(session.gridTabs[0].voices[1]).toHaveLength(3);
        session.gesture({ lane: 1, step: 0, type: 'toggle' });
        expect(heard()).toContain('sd - -');
    });

    test('a refused shortening keeps no ghosts', () => {
        const { engine, session } = harness(
            "const d = $grid('<bd - bd ->*16', { mode: 'kit' })",
        );
        engine.refuses = true;
        session.gesture({ lane: 0, length: 2, type: 'length' });
        expect(session.gridTabs[0].ghosts[0]).toEqual([]);
    });

    test('a kit hit turned off and on again keeps its velocity and ratchet', () => {
        const { heard, session } = harness(
            "const d = $grid('<bd\\'3*2 - bd -, - sd - ->*4', { mode: 'kit' })",
        );
        session.gesture({ lane: 0, step: 0, type: 'toggle' });
        session.gesture({ lane: 0, step: 0, type: 'toggle' });
        expect(heard()).toContain("bd'3*2");
    });
});

describe('the grid session’s key', () => {
    test('a $grid with a scale is in key, its steps degrees', () => {
        const { session } = harness(
            "a: $sine($grid('<0 2>*16', { scale: 'd(dorian)' }))",
        );
        const [tab] = session.gridTabs;
        expect(tab.inKey).toBe(true);
        expect(tab.key).toEqual({
            intervals: [0, 2, 3, 5, 7, 9, 10],
            octave: null,
            root: 2,
            scale: 'dorian',
        });
        expect(session.writeOf('$grid-1')).toEqual({
            scale: 'd(dorian)',
            steps: '<0 2>*16',
            struct: null,
        });
    });

    test('an edit in key plays degrees of the scale', () => {
        const { calls, pattern, session } = harness(
            "a: $sine($grid('<0 - - ->*16', { scale: 'c(minor)' }))",
        );
        session.gesture({ notes: ['4+'], steps: [2], type: 'notes' });
        expect(calls.writes).toEqual([
            [
                '$grid-1',
                { scale: 'c(minor)', steps: '<0 - 4+ ->*16', struct: null },
            ],
        ]);
        expect(pattern()).toMatchObject({
            __kind: 'ScalePattern',
            pattern: { source: '<0 - 4+ ->*16' },
            scale: 'c(minor)',
        });
    });

    test('an octave writes the root’s, and the degrees move with it', () => {
        const { calls, pattern, session } = harness(
            "a: $sine($grid('<0 2>*16', { scale: 'c(minor)' }))",
        );
        session.gesture({ octave: 3, type: 'key' });
        session.gesture({ octave: 9, type: 'key' });
        expect(calls.writes.map(([, write]) => write)).toEqual([
            { scale: 'c3(minor)', steps: '<0 2>*16', struct: null },
        ]);
        expect(pattern()).toMatchObject({ scale: 'c3(minor)' });
        expect(session.gridTabs[0].key.octave).toBe(3);
    });

    test('a new key in key keeps the degrees, which move into it', () => {
        const { calls, pattern, session } = harness(
            "a: $sine($grid('<0 2>*16', { scale: 'c(minor)' }))",
        );
        session.gesture({ root: 2, type: 'key' });
        session.gesture({ scale: 'dorian', type: 'key' });
        expect(calls.writes.map(([, write]) => write)).toEqual([
            { scale: 'd(minor)', steps: '<0 2>*16', struct: null },
            { scale: 'd(dorian)', steps: '<0 2>*16', struct: null },
        ]);
        expect(pattern()).toMatchObject({ scale: 'd(dorian)' });
    });

    test('going in key writes the notes as degrees, and back again', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c4 - [eb4,g4] e4>*16', { lanes: 2 }))",
        );
        session.gesture({ scale: 'minor', type: 'key' });
        expect(calls.writes).toEqual([]);
        session.gesture({ inKey: true, type: 'key' });
        session.gesture({ inKey: false, type: 'key' });
        expect(calls.writes.map(([, write]) => write)).toEqual([
            { scale: 'c(minor)', steps: '<0 - [2,4] 2+>*16', struct: null },
            { scale: null, steps: '<c4 - [eb4,g4] e4>*16', struct: null },
        ]);
        expect(heard()).toBe('<c4 - [eb4,g4] e4>*16');
    });

    test('a chord symbol goes in key as its notes, as degrees stay', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3:m ->*16', { lanes: 3 }))",
        );
        session.gesture({ inKey: true, type: 'key' });
        expect(calls.writes.at(-1)![1].steps).toBe('<[-7,-6+,-3] ->*16');
        session.gesture({ scale: 'minor', type: 'key' });
        expect(session.gridTabs[0].voices[0]?.[0]).toMatchObject({
            notes: ['-7', '-6+', '-3'],
        });
    });

    test('an undo of a new key plays the old one', () => {
        const { pattern, session } = harness(
            "a: $sine($grid('<0 2>*16', { scale: 'c(minor)' }))",
        );
        session.gesture({ root: 2, type: 'key' });
        session.reverted('$grid-1', {
            scale: 'c(minor)',
            steps: '<0 2>*16',
            struct: null,
        });
        expect(pattern()).toMatchObject({ scale: 'c(minor)' });
        expect(session.gridTabs[0].key.root).toBe(0);
    });

    test('a run keeps the chromatic key the pads light', () => {
        const { run, session } = harness("a: $sine($grid('<c3>*16'))");
        session.gesture({ root: 9, scale: 'minor', type: 'key' });
        run("a: $sine($grid('<e3>*16'))");
        expect(session.gridTabs[0].key).toMatchObject({
            root: 9,
            scale: 'minor',
        });
    });
});

describe('the grid session’s struct and speed', () => {
    const struct = { struct: true } as const;

    test('a $grid with no struct plays every step until one is on', () => {
        const { calls, pattern, session } = harness(
            "a: $sine($grid('<c3 e3>*8'))",
        );
        expect(session.gridTabs[0].struct).toMatchObject({
            stepsPerCycle: 8,
        });
        expect(session.gridTabs[0].struct?.steps).toHaveLength(8);
        session.gesture({ step: 0, type: 'toggle', ...struct });
        expect(pattern()).toMatchObject({
            __kind: 'StructPattern',
            bool_pattern: { source: '<x - - - - - - ->*8' },
        });
        expect(calls.writes.at(-1)?.[1]).toEqual({
            scale: null,
            steps: '<c3 e3>*8',
            struct: '<x - - - - - - ->*8',
        });
        session.gesture({ step: 0, type: 'toggle', ...struct });
        expect(pattern()).toMatchObject({ __kind: 'StepPattern' });
        expect(calls.writes.at(-1)?.[1].struct).toBeNull();
    });

    test('reads the struct written, and edits the steps under it', () => {
        const { heard, pattern, session } = harness(
            "a: $sine($grid('<c3 e3>*8', { struct: '<x - x x>*4' }))",
        );
        expect(session.gridTabs[0].struct).toMatchObject({ stepsPerCycle: 4 });
        session.gesture({ step: 1, type: 'toggle' });
        expect(heard()).toBe('<c3 ->*8');
        expect(pattern()).toMatchObject({
            bool_pattern: { source: '<x - x x>*4' },
        });
    });

    test('the struct takes its own length and speed', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3>*16', { struct: '<x - x x>*4' }))",
        );
        session.gesture({ length: 2, type: 'length', ...struct });
        expect(calls.writes.at(-1)?.[1].struct).toBe('<x ->*4');
        session.gesture({ stepsPerCycle: 8, type: 'speed', ...struct });
        expect(calls.writes.at(-1)?.[1]).toEqual({
            scale: null,
            steps: '<c3>*16',
            struct: '<x ->*8',
        });
    });

    test('the speed sets the steps per cycle', () => {
        const { heard, session } = harness("a: $sine($grid('<c3 e3>*16'))");
        session.gesture({ stepsPerCycle: 12, type: 'speed' });
        expect(heard()).toBe('<c3 e3>*12');
        expect(session.gridTabs[0].stepsPerCycle).toBe(12);
    });

    test('a kit takes a speed but no struct', () => {
        const { heard, session } = harness(
            "a: $sine($grid('<bd ->*16', { mode: 'kit' }))",
        );
        session.gesture({ step: 1, type: 'toggle', ...struct });
        expect(heard()).toBe('<bd ->*16');
        session.gesture({ stepsPerCycle: 8, type: 'speed' });
        expect(heard()).toBe('<bd ->*8');
    });

    test('a kit lane takes a speed of its own', () => {
        const { heard, session } = harness(
            "a: $sine($grid('<bd -, - sd>*16', { mode: 'kit' }))",
        );
        session.gesture({ lane: 1, stepsPerCycle: 12, type: 'speed' });
        expect(squashed(heard() ?? '')).toBe('<bd ->*16, <- sd>*12');
        expect(session.gridTabs[0].laneSpeeds?.slice(0, 3)).toEqual([
            16, 12, 16,
        ]);
        session.gesture({ stepsPerCycle: 8, type: 'speed' });
        expect(squashed(heard() ?? '')).toBe('< bd -, - sd >*8');
    });

    test('a note-mode $grid takes no lane speed', () => {
        const { heard, session } = harness("a: $sine($grid('<c3 e3>*16'))");
        session.gesture({ lane: 0, stepsPerCycle: 8, type: 'speed' });
        expect(heard()).toBe('<c3 e3>*16');
    });

    test('an undo of a struct plays without it', () => {
        const { pattern, session } = harness("a: $sine($grid('<c3 e3>*8'))");
        session.gesture({ step: 0, type: 'toggle', ...struct });
        session.reverted('$grid-1', {
            scale: null,
            steps: '<c3 e3>*8',
            struct: null,
        });
        expect(pattern()).toMatchObject({ __kind: 'StepPattern' });
        expect(session.writeOf('$grid-1')?.struct).toBeNull();
    });
});

describe('a tie through the end of the loop', () => {
    test('plays the last note held into the start, and writes it', () => {
        const { heard, pattern, session } = harness(
            "a: $sine($grid('<c3 - e3 ->*4'))",
        );
        session.gesture({ from: 2, to: 0, type: 'tie' });
        expect(heard()).toBe('<_ - e3 _>*4');
        expect(pattern()).toMatchObject({ late: [2, 4] });
        session.gesture({ step: 2, type: 'toggle' });
        expect(heard()).toBe('<- - - ->*4');
        expect(pattern()).toMatchObject({ late: null });
    });
});

describe('the grid session’s live notes', () => {
    test('a live note goes to the engine, and one it refuses changes nothing', () => {
        const sent: unknown[] = [];
        let refuses = false;
        const session = new GridSession({
            moduleParams: () => ({}),
            playLiveNote: (...note) => {
                if (refuses) throw new Error('no such module');
                sent.push(note);
            },
            sendSelected: () => {},
            sendSteps: () => {},
            setModuleParam: () => {},
            updates: () => ({ applied: 0, cancelled: 0 }),
        });
        session.playLive({ id: 'grid-1', key: 60, kit: false, on: true });
        refuses = true;
        expect(() =>
            session.playLive({ id: 'grid-1', key: 60, kit: false, on: false }),
        ).not.toThrow();
        expect(sent).toEqual([['grid-1', 60, false, true]]);
    });
});

/** `text` with each run of whitespace one space. */
function squashed(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}
