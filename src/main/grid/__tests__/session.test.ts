import type { PatchGraph } from '@modular/core';
import { describe, expect, test } from 'vitest';

import type { ParamOp } from '../../../shared/paramOps';
import { execPatch } from '../../dsl/__tests__/patchQueries';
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
        sendSteps: (id, text) => calls.steps.push([id, text]),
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
    /** The steps the engine plays for `id`. */
    const heard = (id = '$grid-1') => {
        const pattern = playing.get(id)!.pattern as {
            source?: string;
            pattern?: { source: string };
        };
        return pattern.pattern?.source ?? pattern.source;
    };
    run(patch);
    return { applyQueued, calls, cancelQueued, engine, heard, run, session };
}

describe('the grid session', () => {
    test('has a tab per $grid in call order, the first selected', () => {
        const { calls, session } = harness(
            "a: $sine($grid('<c3>*16'))\nb: $sine($grid())\nconst d = $grid('', { mode: 'kit' })",
        );
        expect(session.tabIds).toEqual(['$grid-1', '$grid-2', '$grid-3']);
        expect(calls.selected).toEqual(['$grid-1']);
    });

    test('a tie from an empty step plays the current note through', () => {
        const { calls, session } = harness("a: $sine($grid('<c3 - - ->*16'))");
        session.gesture({ note: 'e3', type: 'key' });
        session.gesture({ from: 1, to: 3, type: 'tie' });
        expect(calls.steps.map(([, text]) => text)).toEqual(['<c3 e3 _ _>*16']);
    });

    test('a press plays the new steps and sends them to the editor', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c3 - - ->*16', { lanes: 2 }))",
        );
        const gestures: GridGesture[] = [
            { note: 'e3', type: 'key' },
            { step: 2, type: 'toggle' },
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
        session.gesture({ type: 'velocity', velocity: 3 });
        session.gesture({ lane: 1, step: 2, type: 'toggle' });
        const laid = "\n  <\n    bd - -    -,\n    -  - sd'3 -\n  >*4\n";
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
        session.gesture({ note: 'e3', type: 'key' });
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
        session.gesture({ note: 'e3', type: 'key' });
        session.gesture({ step: 1, type: 'toggle' });
        expect(calls.steps).toEqual([]);
        expect(session.stepsOf('$grid-1')).toBe('<c3 - - ->*16');
        engine.refuses = false;
        session.gesture({ step: 2, type: 'toggle' });
        expect(heard()).toBe('<c3 - e3 ->*16');
    });

    test('an undo in the editor plays the reverted steps', () => {
        const { heard, session } = harness("a: $sine($grid('<c3 ->*16'))");
        session.gesture({ step: 1, type: 'toggle' });
        session.reverted('$grid-1', '<c3 ->*16');
        expect(heard()).toBe('<c3 ->*16');
        expect(session.stepsOf('$grid-1')).toBe('<c3 ->*16');
    });

    test('an undo to steps the engine refuses keeps what plays', () => {
        const { heard, session } = harness("a: $sine($grid('<c3 ->*16'))");
        session.reverted('$grid-1', '<c3 . e3>*16');
        expect(heard()).toBe('<c3 ->*16');
        expect(session.stepsOf('$grid-1')).toBe('<c3 ->*16');
    });

    test('a press while a run compiles is heard after it', () => {
        const { heard, run, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        session.gesture({ note: 'e3', type: 'key' });
        run("a: $sine($grid('<c3 - - ->*16', { lanes: 2 }))", {
            during: () => session.gesture({ step: 2, type: 'toggle' }),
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

    test('a run keeps the key and velocity of a tab whose steps changed', () => {
        const { calls, run, session } = harness(
            "a: $sine($grid('<c3 - - ->*16'))",
        );
        session.gesture({ note: 'e3', type: 'key' });
        session.gesture({ type: 'velocity', velocity: 3 });
        run("a: $sine($grid('<c3 - g3 ->*16'))");
        session.gesture({ step: 1, type: 'toggle' });
        expect(calls.steps.at(-1)![1]).toBe("<c3 e3'3 g3 ->*16");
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
    test('a param gesture sets a step’s setting, and null takes it off', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c3 - <e3 g3> ->*16'))",
        );
        session.gesture({
            param: 'velocity',
            step: 0,
            type: 'param',
            value: 3,
        });
        session.gesture({ param: 'ratchet', step: 0, type: 'param', value: 2 });
        session.gesture({
            loop: 1,
            param: 'chance',
            step: 2,
            type: 'param',
            value: 0.5,
        });
        session.gesture({
            param: 'velocity',
            step: 0,
            type: 'param',
            value: null,
        });
        expect(calls.steps.map(([, text]) => text)).toEqual([
            "<c3'3 - <e3 g3> ->*16",
            "<c3'3*2 - <e3 g3> ->*16",
            "<c3'3*2 - <e3 g3?0.5> ->*16",
            '<c3*2 - <e3 g3?0.5> ->*16',
        ]);
        expect(heard()).toBe('<c3*2 - <e3 g3?0.5> ->*16');
    });

    test('a param gesture edits a kit lane’s hit', () => {
        const { heard, session } = harness(
            "const d = $grid('<bd - - -,\\nsd sd - ->*4', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        session.gesture({
            lane: 1,
            param: 'ratchet',
            step: 1,
            type: 'param',
            value: 4,
        });
        expect(heard()).toBe(
            '\n  <\n    bd -    - -,\n    sd sd*4 - -\n  >*4\n',
        );
    });

    test('a loops gesture makes a step play steps in turn, and plain again', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c3 - e3 ->*16'))",
        );
        session.gesture({ count: 3, step: 2, type: 'loops' });
        session.gesture({ loop: 1, step: 2, type: 'toggle' });
        session.gesture({ count: 1, step: 2, type: 'loops' });
        expect(calls.steps.map(([, text]) => text)).toEqual([
            '<c3 - <e3 e3 e3> ->*16',
            '<c3 - <e3 - e3> ->*16',
            '<c3 - e3 ->*16',
        ]);
        expect(heard()).toBe('<c3 - e3 ->*16');
    });

    test('a param or loops gesture out of range changes nothing', () => {
        const { calls, heard, session } = harness(
            "a: $sine($grid('<c3 - e3 ->*16'))",
        );
        const refused: GridGesture[] = [
            { param: 'velocity', step: 0, type: 'param', value: 0 },
            { param: 'velocity', step: 0, type: 'param', value: 5.5 },
            { param: 'velocity', step: 0, type: 'param', value: NaN },
            { param: 'ratchet', step: 0, type: 'param', value: 5 },
            { param: 'ratchet', step: 0, type: 'param', value: 1.5 },
            { param: 'chance', step: 0, type: 'param', value: 1.5 },
            { param: 'chance', step: 0, type: 'param', value: -0.5 },
            { param: 'chance', step: 256, type: 'param', value: 0.5 },
            { lane: 0, param: 'chance', step: 0, type: 'param', value: 0.5 },
            {
                loop: -1,
                param: 'chance',
                step: 0,
                type: 'param',
                value: 0.5,
            },
            { count: 0, step: 0, type: 'loops' },
            { count: 9, step: 0, type: 'loops' },
            { count: 2.5, step: 0, type: 'loops' },
            { count: 2, step: -1, type: 'loops' },
            { count: 2, lane: 1, step: 0, type: 'loops' },
        ];
        refused.forEach((g) => session.gesture(g));
        expect(calls.steps).toEqual([]);
        expect(heard()).toBe('<c3 - e3 ->*16');
    });

    test('a kit gesture out of the kit’s lanes changes nothing', () => {
        const { calls, session } = harness(
            "const d = $grid('<bd - - ->*4', { mode: 'kit' })\nk: $sine(d.k.bd._gate)",
        );
        session.gesture({ count: 2, lane: 8, step: 0, type: 'loops' });
        session.gesture({
            lane: -1,
            param: 'velocity',
            step: 0,
            type: 'param',
            value: 2,
        });
        expect(calls.steps).toEqual([]);
        session.gesture({ count: 2, lane: 0, step: 0, type: 'loops' });
        expect(calls.steps.at(-1)![1]).toBe('<<bd bd> - - ->*4');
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
