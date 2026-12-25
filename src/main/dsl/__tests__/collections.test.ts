/** Collections, chain methods and deferred signals wire their lanes into the graph. */

import { describe, expect, test } from 'vitest';
import {
    cable,
    execPatch,
    findModules,
    liftedSignals,
    params,
    stripSpans,
    userModules,
} from './patchQueries';

describe('collections', () => {
    test('$c spreads collections into a new collection', () => {
        const patch = execPatch(
            'out: $c(...$sine("C4"), ...$saw("E4")).amp(0.5)',
        );
        expect(params(patch, '$amp')).toEqual({
            input: [cable('out/$sine-1', 'sin'), cable('out/$saw-1')],
            factor: 0.5,
        });
    });

    test('$r spreads ranged collections', () => {
        const patch = execPatch(
            'out: $r(...$sine("C4"), ...$saw("E4")).range(0, 1)',
        );
        expect(params(patch, '$remap')).toEqual({
            input: [cable('out/$sine-1', 'sin'), cable('out/$saw-1')],
            outMin: 0,
            outMax: 1,
        });
    });

    test('$c with noise (ranged lanes, no spread needed)', () => {
        const patch = execPatch('out: $c($noise("white"), $noise("pink"))');
        expect(findModules(patch, '$noise').length).toBe(2);
    });

    test('collection indexing', () => {
        const patch = execPatch('out: $sine("C4")[0]');
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$c lifts bare numbers and strings into $signal modules', () => {
        const patch = execPatch('out: $c(440, "c4", $sine("e3"))');
        // Two scalars (number + note string) become two $signal modules.
        expect(liftedSignals(patch).length).toBe(2);
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('$c lifts scalars nested inside an array argument', () => {
        const patch = execPatch('out: $c([880, "100hz"], $saw("c3"))');
        expect(liftedSignals(patch).length).toBe(2);
        expect(findModules(patch, '$saw').length).toBe(1);
    });

    test('$c treats a bare string as one signal, not spread chars', () => {
        const patch = execPatch('out: $c("100hz")');
        expect(liftedSignals(patch).length).toBe(1);
    });
});

describe('chaining methods', () => {
    test('.amp() creates a $amp module', () => {
        const patch = execPatch('out: $sine("C4").amp(0.5)');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$amp').length).toBeGreaterThan(0);
    });

    test('.gain() creates a $gain module', () => {
        const patch = execPatch('out: $sine("C4").gain(2.5)');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$gain').length).toBeGreaterThan(0);
    });

    test('.exp() raises to a plain power', () => {
        const patch = execPatch('out: $sine("C4").exp(2)');
        expect(findModules(patch, '$sine').length).toBe(1);
        const [pow] = findModules(patch, '$exp');
        expect(pow.params).toMatchObject({ exponent: 2 });
    });

    test('.scope() adds a scope entry with steady defaults (500 ms roll, [-5, 5])', () => {
        const patch = execPatch('out: $sine("C4").scope()');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(patch.scopes.length).toBeGreaterThan(0);
        const scope = patch.scopes[0] as (typeof patch.scopes)[number] & {
            rangeExplicit?: boolean;
        };
        expect(scope.lanes).toBeDefined();
        expect(scope.lanes.length).toBe(1);
        expect(scope.lanes[0].lane).toBe(0);
        expect(scope.msPerFrame).toBe(0);
        expect(scope.timebaseDivision).toBeUndefined();
        expect(scope.range).toEqual([-5, 5]);
        expect(scope.rangeExplicit).toBeUndefined();
        expect(scope.triggerThreshold).toBeUndefined();
    });

    test('.scope() explicit options pin individual axes cleanly', () => {
        const firstScope = (code: string) =>
            execPatch(code).scopes[0] as (typeof patchScopes)[number] & {
                rangeExplicit?: boolean;
            };
        const patchScopes = execPatch('out: $sine("C4").scope()').scopes;

        const pinnedRange = firstScope(
            'out: $sine("C4").scope({ range: [-10, 10] })',
        );
        expect(pinnedRange.range).toEqual([-10, 10]);
        expect(pinnedRange.rangeExplicit).toBe(true);
        expect(pinnedRange.msPerFrame).toBe(0);
        expect(pinnedRange.triggerThreshold).toBeUndefined();

        const autoTrig = firstScope(
            'out: $sine("C4").scope({ trigger: true })',
        );
        expect(autoTrig.triggerThreshold).toEqual([0, 'Trig']);

        const pinnedTrig = firstScope(
            'out: $sine("C4").scope({ trigger: 0.5 })',
        );
        expect(pinnedTrig.triggerThreshold).toEqual([500, 'Trig']);
        expect(pinnedTrig.msPerFrame).toBe(0);
        expect(pinnedTrig.rangeExplicit).toBeUndefined();

        const singleTrig = firstScope(
            'out: $sine("C4").scope({ trigger: "single" })',
        );
        expect(singleTrig.triggerThreshold).toEqual([0, 'Single']);

        const singleThresh = firstScope(
            'out: $sine("C4").scope({ trigger: ["single", 1.25] })',
        );
        expect(singleThresh.triggerThreshold).toEqual([1250, 'Single']);

        const freeRun = firstScope(
            'out: $sine("C4").scope({ trigger: false })',
        );
        expect(freeRun.triggerThreshold).toBeUndefined();
        expect(freeRun.msPerFrame).toBe(0);
        expect(freeRun.rangeExplicit).toBeUndefined();

        const musical = firstScope(
            'out: $sine("C4").scope({ timebase: "bar" })',
        );
        expect(musical.timebaseDivision).toBe('bar');
        expect(musical.rangeExplicit).toBeUndefined();

        expect(() =>
            execPatch('out: $sine("C4").scope({ timebase: "century" })'),
        ).toThrow(/timebase/);
        expect(() =>
            execPatch('out: $sine("C4").scope({ timebase: 0 })'),
        ).toThrow(/timebase/);

        const tall = execPatch('out: $sine("C4").scope({ height: 180 })')
            .scopes[0] as { height?: number };
        expect(tall.height).toBe(180);

        const clamped = execPatch('out: $sine("C4").scope({ height: 12 })')
            .scopes[0] as { height?: number };
        expect(clamped.height).toBe(128);

        expect(() =>
            execPatch('out: $sine("C4").scope({ height: -10 })'),
        ).toThrow(/height/);
    });

    test('.scope() rejects options it does not take, naming the replacement', () => {
        expect(() =>
            execPatch('out: $sine("C4").scope({ msPerFrame: 20 })'),
        ).toThrow(/no `msPerFrame` option: use `timebase`/);
        expect(() =>
            execPatch('out: $sine("C4").scope({ triggerThreshold: 0 })'),
        ).toThrow(/no `triggerThreshold` option: use `trigger`/);
        expect(() =>
            execPatch(
                'out: $sine("C4").scope({ trigger: true, triggerWaitToRender: false })',
            ),
        ).toThrow(/no `triggerWaitToRender` option: a triggered scope/);
        expect(() => execPatch('out: $sine("C4").scope({ zoom: 2 })')).toThrow(
            /no `zoom` option: it takes timebase, range, trigger/,
        );
        expect(() =>
            execPatch(
                'out: $sine("C4").track({ gain: 1 }).scope({ msPerFrame: 20 })',
            ),
        ).toThrow(/no `msPerFrame` option/);
    });

    test('.scope() with config', () => {
        const patch = execPatch(
            'out: $sine("C4").scope({ timebase: 100, range: [-10, 10] })',
        );
        expect(patch.scopes.length).toBeGreaterThan(0);
        const scope = patch.scopes[0];
        expect(scope.msPerFrame).toBe(100);
        expect(scope.timebaseDivision).toBeUndefined();
        expect(scope.range).toEqual([-10, 10]);
        expect(scope.lanes.length).toBe(1);
    });

    test('.scope() on collection captures all lanes', () => {
        const patch = execPatch('out: $sine(["C4", "E4"]).scope()');
        expect(patch.scopes.length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(2);
        expect(patch.scopes[0].lanes[0].lane).toBe(0);
        expect(patch.scopes[0].lanes[1].lane).toBe(1);
    });

    test('.scope() split mode is carried on the scope entry', () => {
        const patch = execPatch(
            'out: $sine(["C4", "E4"]).scope({ split: "horizontal" })',
        );
        expect(patch.scopes).toHaveLength(1);
        expect(patch.scopes[0].split).toBe('horizontal');
        expect(patch.scopes[0].lanes).toHaveLength(2);
        expect(execPatch('out: $sine("C4").scope()').scopes[0].split).toBe(
            undefined,
        );
        expect(
            execPatch(
                'out: $stereo($sine("C4"), $sine("G4")).scope({ split: "stereo" })',
            ).scopes[0].split,
        ).toBe('stereo');
        expect(() =>
            execPatch('out: $sine("C4").scope({ split: "diagonal" })'),
        ).toThrow(/split/);
    });

    test('.scope() triggerSource resolves lane and stereo side specs and validates errors', () => {
        const stereoL = execPatch(
            'out: $stereo($sine("C3"), $sine("G3")).scope({ triggerSource: "L" })',
        ).scopes[0];
        expect(stereoL.triggerSource).toEqual(stereoL.lanes[0]);

        const stereoR = execPatch(
            'out: $stereo($sine("C3"), $sine("G3")).scope({ triggerSource: "R" })',
        ).scopes[0];
        expect(stereoR.triggerSource).toEqual(stereoR.lanes[1]);

        const polyMono = execPatch(
            'out: $sine(["C3", "E3", "G3"]).scope({ triggerSource: 2 })',
        ).scopes[0];
        expect(polyMono.triggerSource).toEqual(polyMono.lanes[2]);

        const polyStereo = execPatch(
            'out: $stereo($saw(["C3", "E3"]), $sine(["G3", "B3"])).scope({ split: "stereo", triggerSource: [1, "R"] })',
        ).scopes[0];
        expect(polyStereo.lanes).toHaveLength(4);
        expect(polyStereo.triggerSource).toEqual(polyStereo.lanes[3]);

        expect(() =>
            execPatch('out: $sine("C3").scope({ triggerSource: "R" })'),
        ).toThrow(/right channel|mono/i);
        expect(() =>
            execPatch('out: $sine(["C3", "E3"]).scope({ triggerSource: 3 })'),
        ).toThrow(/out of range/);
        expect(() =>
            execPatch('out: $sine("C3").scope({ triggerSource: "X" })'),
        ).toThrow(/triggerSource/);
    });

    test('.scope() on indexed output captures single lane', () => {
        const patch = execPatch('out: $sine(["C4", "E4"])[1].scope()');
        expect(patch.scopes.length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(1);
        expect(patch.scopes[0].lanes[0].lane).toBe(1);
    });

    test('a ranged lane .range() remaps', () => {
        const patch = execPatch('out: $sine("C4")[0].range("C3", "C5")');
        expect(findModules(patch, '$sine').length).toBe(1);
        expect(findModules(patch, '$remap').length).toBeGreaterThan(0);
    });

    test('a chained 2-arg .range() maps from the range the engine knows', () => {
        // The first .range(0, 1) is ranged, so the chained .range(0, 5) leaves
        // its input range to the engine, which reads the first remap's bounds.
        const patch = execPatch('out: $sine("1hz").range(0, 1).range(0, 5)');
        const remaps = findModules(patch, '$remap');
        expect(remaps.length).toBe(2);
        const chained = remaps.find(
            (m) => m.params.outMin === 0 && m.params.outMax === 5,
        );
        expect(chained).toBeDefined();
        expect(chained!.params).not.toHaveProperty('inMin');
        expect(chained!.params).not.toHaveProperty('inMax');
    });
});

describe('pipe vs direct call', () => {
    test('piping into $lpf builds the same graph as calling it', () => {
        const graph = (source: string) =>
            stripSpans(userModules(execPatch(source)));
        expect(graph('out: $saw("c").pipe(e => $lpf(e, "1000hz"))')).toEqual(
            graph('out: $lpf($saw("c"), "1000hz")'),
        );
    });
});

describe('$setLanes', () => {
    test('.setLanes(2) on a 3-voice spread builds one $setLanes folding 3→2', () => {
        const patch = execPatch(
            'const _ = $saw($spread(0, 5, 3)).setLanes(2).scope()',
        );
        const setLanesModules = findModules(patch, '$setLanes');
        expect(setLanesModules.length).toBe(1);
        expect(setLanesModules[0].params.lanes).toBe(2);
        // The collection's 3 lanes arrive as the single poly `input`.
        expect(Array.isArray(setLanesModules[0].params.input)).toBe(true);
        expect((setLanesModules[0].params.input as unknown[]).length).toBe(3);
        // Output lane count is the fold-down target.
        expect(patch.scopes[0].lanes.length).toBe(2);
    });

    test('$setLanes(src, 2) factory form matches the chain form', () => {
        const patch = execPatch(
            'const _ = $setLanes($saw($spread(0, 5, 3)), 2).scope()',
        );
        expect(findModules(patch, '$setLanes').length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(2);
    });

    test('.setLanes() defaults to mono', () => {
        const patch = execPatch(
            'const _ = $saw($spread(0, 5, 3)).setLanes().scope()',
        );
        expect(findModules(patch, '$setLanes').length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(1);
    });

    test('.setLanes(2, { mode }) sets how lanes combine', () => {
        const patch = execPatch(
            'const _ = $saw($spread(0, 5, 3)).setLanes(2, { mode: "average" }).scope()',
        );
        expect(findModules(patch, '$setLanes')[0].params.mode).toBe('average');
    });

    test('.setLanes(2) pans a single lane to stereo center', () => {
        const patch = execPatch('const _ = $saw("c4").setLanes(2).scope()');
        expect(findModules(patch, '$setLanes').length).toBe(1);
        expect(patch.scopes[0].lanes.length).toBe(2);
    });
});

describe('deferred signals', () => {
    test('$deferred creates placeholder', () => {
        const source = `
            const fb = $deferred()
            const sig = $slew(fb[0], { rise: 0.01, fall: 0.01 })
            const _ = fb.set(sig)
            out: sig
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$slew').length).toBe(1);
    });

    test('$deferred with multiple lanes', () => {
        const source = `
            const fb = $deferred(2)
            const _ = fb.set($sine(["C4", "E4"]))
            out: fb
        `;
        const patch = execPatch(source);
        expect(findModules(patch, '$sine').length).toBe(1);
    });

    test('unset deferred used as a module param throws', () => {
        expect(() =>
            execPatch('const d = $deferred()\nout: $sine(d[0])'),
        ).toThrow(/Unset DeferredModuleOutput used as a module param/);
    });

    test('unset deferred used in a scope throws', () => {
        expect(() =>
            execPatch(
                'const d = $deferred()\nconst _ = d[0].scope()\nout: $sine(0)',
            ),
        ).toThrow(/Unset DeferredModuleOutput used in a scope/);
    });

    test('DeferredCollection.set lifts a bare number into one $signal shared by all lanes', () => {
        const patch = execPatch(
            'const fb = $deferred(2)\nout: $sine(fb)\nconst _ = fb.set(2.5)',
        );
        expect(liftedSignals(patch).length).toBe(1);
        const sine = findModules(patch, '$sine')[0];
        const freq = sine.params.freq as Array<{
            type: string;
            module: string;
        }>;
        expect(freq).toHaveLength(2);
        for (const link of freq) {
            expect(link.type).toBe('cable');
            expect(
                patch.modules.find((m) => m.id === link.module)?.moduleType,
            ).toBe('$signal');
        }
    });

    test('DeferredCollection.set treats a note string as one signal, not spread chars', () => {
        const patch = execPatch(
            "const fb = $deferred(2)\nout: $sine(fb)\nconst _ = fb.set('c4')",
        );
        expect(liftedSignals(patch).length).toBe(1);
    });

    test('DeferredCollection.set with an empty iterable throws', () => {
        expect(() =>
            execPatch(
                'const fb = $deferred()\nout: $sine(fb[0])\nconst _ = fb.set([])',
            ),
        ).toThrow(/requires at least one signal/);
    });
});
