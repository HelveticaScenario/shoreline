import { describe, expect, test } from 'vitest';

import { execPatch } from '../../dsl/__tests__/patchQueries';
import { GridSession, type GridGesture } from '../session';

function harness(patch: string) {
    const calls = {
        params: [] as [string, string, Record<string, unknown>][],
        selected: [] as (string | null)[],
        steps: [] as [string, string][],
    };
    /** The changes a run waiting to compile makes again once it is in. */
    const waiting: (() => void)[] = [];
    let runWaits = false;
    const session = new GridSession({
        change: (apply) => {
            apply();
            if (runWaits) {
                waiting.push(apply);
            }
        },
        sendSelected: (id) => calls.selected.push(id),
        sendSteps: (id, text) => calls.steps.push([id, text]),
        setModuleParam: (id, type, params) =>
            calls.params.push([id, type, params as Record<string, unknown>]),
    });
    session.patchApplied(execPatch(patch));
    /** Run `next` as a patch that waits to compile while `during` happens. */
    const runWhile = (next: string, during: () => void) => {
        runWaits = true;
        during();
        runWaits = false;
        session.patchApplied(execPatch(next));
        waiting.splice(0).forEach((apply) => apply());
    };
    return { calls, runWhile, session };
}

/** The steps a module was last given. */
function lastSource(params: Record<string, unknown>): string {
    const pattern = params.pattern as {
        source?: string;
        pattern?: { source: string };
    };
    return pattern.source ?? pattern.pattern!.source;
}

describe('the grid session', () => {
    test('has a tab per $grid in call order, the first selected', () => {
        const { calls, session } = harness(
            "a: $sine($grid('c3'))\nb: $sine($grid())\nconst d = $grid('', { mode: 'kit' })",
        );
        expect(session.tabIds).toEqual(['$grid-1', '$grid-2', '$grid-3']);
        expect(calls.selected).toEqual(['$grid-1']);
    });

    test('a press plays the new steps and sends them to the editor', () => {
        const { calls, session } = harness(
            "a: $sine($grid('c3 - - -', { lanes: 2 }))",
        );
        const gestures: GridGesture[] = [
            { note: 'e3', type: 'key' },
            { step: 2, type: 'toggle' },
            { notes: ['c3', 'g3'], steps: [0], type: 'notes' },
            { from: 2, to: 3, type: 'tie' },
        ];
        gestures.forEach((g) => session.gesture(g));
        expect(calls.steps.map(([, text]) => text)).toEqual([
            'c3 - e3 -',
            '[c3,g3] - e3 -',
            '[c3,g3] - e3 _',
        ]);
        const [id, type, params] = calls.params.at(-1)!;
        expect([id, type, lastSource(params)]).toEqual([
            '$grid-1',
            '$cycle',
            '[c3,g3] - e3 _',
        ]);
        expect(params.lanes).toBe(2);
        expect(params.__argument_spans).toBeDefined();
        // What the grid wrote runs as a patch too.
        execPatch(
            `a: $sine($grid('${session.stepsOf('$grid-1')}', { lanes: 2 }))`,
        );
    });

    test('a kit press writes the lane’s voice', () => {
        const { calls, session } = harness(
            "const d = $grid('bd - - -', { mode: 'kit', stepsPerCycle: 4 })\nk: $sine(d.k.bd._gate)",
        );
        session.gesture({ type: 'velocity', velocity: 3 });
        session.gesture({ lane: 1, step: 2, type: 'toggle' });
        expect(calls.steps).toEqual([['$grid-1', "bd - - -,\n-  - sd'3 -"]]);
        expect(lastSource(calls.params[0][2])).toBe("bd - - -,\n-  - sd'3 -");
    });

    test('an edit that changes nothing sends nothing', () => {
        const { calls, session } = harness("a: $sine($grid('c3'))");
        session.gesture({ note: 'e3', type: 'key' });
        session.gesture({ length: 1, type: 'length' });
        expect(calls.steps).toEqual([]);
        expect(calls.params).toEqual([]);
    });

    test('an undo in the editor plays the reverted steps', () => {
        const { calls, session } = harness("a: $sine($grid('c3 -'))");
        session.gesture({ step: 1, type: 'toggle' });
        session.reverted('$grid-1', 'c3 -');
        expect(lastSource(calls.params.at(-1)![2])).toBe('c3 -');
        expect(session.stepsOf('$grid-1')).toBe('c3 -');
    });

    test('a press while a run compiles is played again after it', () => {
        const { calls, runWhile, session } = harness(
            "a: $sine($grid('c3 - - -'))",
        );
        session.gesture({ note: 'e3', type: 'key' });
        runWhile("a: $sine($grid('c3 - - -', { lanes: 2 }))", () =>
            session.gesture({ step: 2, type: 'toggle' }),
        );
        const [, , params] = calls.params.at(-1)!;
        expect([lastSource(params), params.lanes]).toEqual(['c3 - e3 -', 2]);
        session.gesture({ step: 3, type: 'toggle' });
        expect(session.stepsOf('$grid-1')).toBe('c3 - e3 e3');
    });

    test('a run keeps the key and velocity of a tab whose steps changed', () => {
        const { calls, session } = harness("a: $sine($grid('c3 - - -'))");
        session.gesture({ note: 'e3', type: 'key' });
        session.gesture({ type: 'velocity', velocity: 3 });
        session.patchApplied(execPatch("a: $sine($grid('c3 - g3 -'))"));
        session.gesture({ step: 1, type: 'toggle' });
        expect(calls.steps.at(-1)![1]).toBe("c3 e3'3 g3 -");
    });

    test('a run keeps the selection, or moves it to the nearest tab', () => {
        const { calls, session } = harness(
            "a: $sine($grid('c3'))\nb: $sine($grid('e3'))\nc: $sine($grid('g3'))",
        );
        session.select('$grid-3');
        session.patchApplied(
            execPatch(
                "a: $sine($grid('c3'))\nb: $sine($grid('e3'))\nc: $sine($grid('g3'))",
            ),
        );
        session.patchApplied(execPatch("a: $sine($grid('c3'))"));
        session.patchApplied(execPatch('a: $sine(1)'));
        expect(calls.selected).toEqual(['$grid-1', '$grid-3', '$grid-1', null]);
    });

    test('a run keeps what a tab remembers while its steps are unchanged', () => {
        const patch = "a: $sine($grid('c3 e3'))";
        const { calls, session } = harness(patch);
        session.gesture({ step: 1, type: 'toggle' });
        session.patchApplied(execPatch("a: $sine($grid('c3 -'))"));
        session.gesture({ step: 1, type: 'toggle' });
        expect(calls.steps.at(-1)![1]).toBe('c3 e3');
    });
});
