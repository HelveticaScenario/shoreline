/** Patterns play through the $cycle they build, with the settings they carry. */

import { validatePatchGraph } from '@modular/core';
import { isKind, parsedSource } from '../miniNotation/__tests__/kinds';
import { describe, expect, test } from 'vitest';
import { execPatch, findModules } from './patchQueries';

describe('sequencing', () => {
    test('$() pattern builds a $cycle', () => {
        const patch = execPatch('out: $("c4 e4 g4 b4")');
        expect(findModules(patch, '$cycle').length).toBe(1);
    });

    test('every pattern kind builds a $cycle', () => {
        const patch = execPatch(`
            out: $("c4 e4");
            out2: $("0 2 4").scale("C(major)");
            out3: $arrange([2, $("c4")], [1, $("e4")]);
            out4: $("c4 e4").fast(2).slow(3).struct("x ~").beat("0", 4);
        `);
        expect(findModules(patch, '$cycle').length).toBe(4);
    });

    test('.ribbon() sets ribbon on $cycle', () => {
        const patch = execPatch('out: $("c4 e4").ribbon(0, 2)');
        const [mod] = findModules(patch, '$cycle');
        expect((mod.params as { ribbon: unknown }).ribbon).toEqual([0, 2]);
    });

    test('.playhead, .ribbon, .groove, .velocity, and .lanes set $cycle params', () => {
        const patch = execPatch(
            'out: $("c4 e4").playhead($clock._playhead.mul(0.5)).ribbon(1, 2).lanes(3).velocity(2).groove(0)',
        );
        const [a] = findModules(patch, '$cycle');
        expect(a.params.ribbon).toEqual([1, 2]);
        expect(a.params.playhead).toBeDefined();
        expect(a.params.lanes).toBe(3);
        expect(a.params.velocity).toBe(2);
        expect(a.params.groove).toBe(0);
    });

    test('cycle settings carry through pattern methods, latest first', () => {
        const patch = execPatch(`
            out: $("0 2").ribbon(0, 2).fast(2).scale("c(major)").trans("1")
                .ribbon(1, 3).slow(2);
        `);
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.ribbon).toEqual([1, 3]);
    });

    test('cycle settings override earlier settings on derived patterns', () => {
        const patch = execPatch(`
            const seq = $("c4 e4").ribbon(1, 2);
            out: seq;
            out2: seq.ribbon(3, 4);
        `);
        expect(
            findModules(patch, '$cycle').map((m) => m.params.ribbon),
        ).toEqual([
            [1, 2],
            [3, 4],
        ]);
    });

    test('a pattern with cycle settings plays apart from the one it came from', () => {
        const patch = execPatch(`
            const seq = $("c4 e4");
            out: seq;
            out2: seq.ribbon(0, 2);
        `);
        expect(
            findModules(patch, '$cycle').map((m) => m.params.ribbon),
        ).toEqual([undefined, [0, 2]]);
    });

    test('an $arrange section with cycle settings is rejected', () => {
        expect(() =>
            execPatch('out: $arrange([1, $("c4").ribbon(0, 2)])'),
        ).toThrow(/call them on the \$arrange\(\.\.\.\) result/);
    });

    test('a lane of a sequence feeds each input its fitting output', () => {
        const patch = execPatch(`
            const seq = $('[c4,e4] [g4,b4]');
            out: $sine(seq[1]).amp($perc(seq[1]));
        `);
        const [cycle] = findModules(patch, '$cycle');
        const [sine] = findModules(patch, '$sine');
        const [perc] = findModules(patch, '$perc');
        expect(sine.params.freq).toMatchObject([
            { lane: 1, module: cycle.id, port: 'cv' },
        ]);
        expect(perc.params.trigger).toMatchObject([
            { lane: 1, module: cycle.id, port: 'trig' },
        ]);
    });

    test('an array in a signal param spreads the collections inside it', () => {
        const patch = execPatch('out: $sine([$("c4, g4"), "e4"])');
        const [sine] = findModules(patch, '$sine');
        expect(sine.params.freq).toHaveLength(3);
    });

    test('MIDI-number and scale-interval signal strings are rejected', () => {
        expect(() => execPatch('out: $sine("60m")')).toThrow();
        expect(() => execPatch('out: $sine("4s(C:major)")')).toThrow();
    });

    test('$c lifts single values to $signal and takes a pattern', () => {
        const patch = execPatch('out: $c($("c4 e4"), "c4", 440)');
        expect(findModules(patch, '$cycle').length).toBe(1);
        const lifted = findModules(patch, '$signal').filter(
            (m) => m.params.value === 'c4' || m.params.value === 440,
        );
        expect(lifted.length).toBe(2);
    });

    test('$c rejects values that are not signals', () => {
        expect(() => execPatch('out: $c({})')).toThrow(/\$c: cannot make/);
        expect(() => execPatch('out: $c(undefined)')).toThrow(
            /\$c: cannot make/,
        );
    });

    test('$keyframes with keyframes', () => {
        const patch = execPatch(
            'out: $keyframes([[$hzToV(440), 0], [$hzToV(880), 1]])',
        );
        expect(findModules(patch, '$keyframes').length).toBe(1);
    });

    test('$(...).scale(...) builds a scale-degree pattern', () => {
        const single = execPatch('out: $("0 2 4 5 7").scale("C(major)")');
        expect(findModules(single, '$cycle').length).toBe(1);
        // Chained .add folds a second source additively.
        const chained = execPatch(
            'out: $("0 2 4").scale("C(major)").trans("0 3")',
        );
        expect(findModules(chained, '$cycle').length).toBe(1);
    });

    test('$arrange(...) builds an arrangement end-to-end', () => {
        // Round-trips the ArrangePattern wire payload through the native
        // deserializer (via deriveLaneCount) — a clean build proves Rust
        // accepted it through from_arrange_payload.
        const patch = execPatch(
            'out: $arrange([2, $("0 2 4").scale("C(major)")], [2, $("0 2 4").scale("A(min)")])',
        );
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern as {
            __kind: string;
            sections: Array<{
                cycles: number | string;
                pattern: { __kind: string };
            }>;
        };
        expect(pattern.__kind).toBe('ArrangePattern');
        expect(pattern.sections.length).toBe(2);
        expect(pattern.sections[0].cycles).toBe(2);
        expect(pattern.sections[0].pattern.__kind).toBe('ScalePattern');
    });

    test('$arrange supports an Infinity tail and nesting', () => {
        const inf = execPatch(
            'out: $arrange([2, $("c4")], [Infinity, $("0 2 4").scale("f(lydian)")])',
        );
        const infPattern = findModules(inf, '$cycle')[0].params.pattern as {
            sections: Array<{ cycles: number | string }>;
        };
        expect(infPattern.sections[1].cycles).toBe('Infinity');

        const nested = execPatch(
            'out: $arrange([2, $("c4")], [2, $arrange([1, $("e4")], [1, $("g4")])])',
        );
        expect(findModules(nested, '$cycle').length).toBe(1);
    });

    test('$arrange surfaces a Rust validation error from a section', () => {
        // A non-integer scale degree inside a section is rejected by the
        // native deserializer (round-tripped via deriveLaneCount).
        expect(() =>
            execPatch('out: $arrange([2, $("1.5").scale("C(major)")])'),
        ).toThrow(/IntervalValue requires integer scale degrees/);
    });

    test('$(...).fast(n) builds end-to-end', () => {
        // Round-trips the FastPattern wire payload through the native
        // deserializer — a clean build proves Rust accepted it through
        // from_fast_payload.
        const patch = execPatch('out: $("c4 e4").fast(2)');
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'FastPattern')).toBe(true);
        if (!isKind(pattern, 'FastPattern')) return;
        expect(isKind(pattern.pattern, 'ParsedPattern')).toBe(true);
        if (isKind(pattern.pattern, 'ParsedPattern')) {
            expect(pattern.pattern.source).toBe('c4 e4');
        }
        // A number factor is a raw constant on the wire.
        expect(pattern.factor).toBe(2);
    });

    test('.fast with a number factor adds no factor highlight span', () => {
        // A bare number is a constant, not a highlightable source: the factor is
        // carried as a raw number and only the wrapped pattern contributes a span.
        const patch = execPatch('out: $("c4 e4").fast(2)');
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'FastPattern')).toBe(true);
        if (!isKind(pattern, 'FastPattern')) return;
        expect(pattern.factor).toBe(2);
        expect(pattern.argument_spans.length).toBe(1);
    });

    test('.fast / .slow accept a patterned factor and compose', () => {
        // Patterned factor string.
        expect(
            findModules(execPatch('out: $("c4 e4").fast("2 4")'), '$cycle')
                .length,
        ).toBe(1);
        // .slow on a scale-degree pattern.
        expect(
            findModules(
                execPatch('out: $("0 2 4").scale("C(major)").slow(2)'),
                '$cycle',
            ).length,
        ).toBe(1);
        // A .fast wrapping an arrangement.
        expect(
            findModules(
                execPatch('out: $arrange([2, $("c4")], [2, $("e4")]).fast(2)'),
                '$cycle',
            ).length,
        ).toBe(1);
    });

    test('$(...).fast(0) is accepted (lowers to silence)', () => {
        // Lenient edge behavior: factor 0 is not rejected at the wire layer.
        expect(
            findModules(execPatch('out: $("c4 e4").fast(0)'), '$cycle').length,
        ).toBe(1);
    });

    test('$(...).struct(s) builds end-to-end', () => {
        // Round-trips the StructPattern wire payload through the native
        // deserializer — a clean build proves Rust accepted it through
        // from_struct_payload.
        const patch = execPatch('out: $("c4 e4").struct("x ~ x x")');
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'StructPattern')).toBe(true);
        if (!isKind(pattern, 'StructPattern')) return;
        expect(isKind(pattern.pattern, 'ParsedPattern')).toBe(true);
        expect(parsedSource(pattern.bool_pattern).source).toBe('x ~ x x');
    });

    test('$(...).beat(t, div) builds end-to-end', () => {
        const patch = execPatch('out: $("c2").beat("0,7,10", 16)');
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);
        const pattern = cycles[0].params.pattern;
        expect(isKind(pattern, 'BeatPattern')).toBe(true);
        if (!isKind(pattern, 'BeatPattern')) return;
        expect(isKind(pattern.pattern, 'ParsedPattern')).toBe(true);
        expect(parsedSource(pattern.t).source).toBe('0,7,10');
        // A number div is a raw constant on the wire.
        expect(pattern.div).toBe(16);
    });

    test.each([
        '$`c4`.struct($`x ~ x`.fast(2))',
        "$`c4`.struct($`0 ~ 2`.scale('c(maj)'))",
        '$`c4`.struct($`bd ~ sd`.kit())',
        '$`bd sd`.kit().struct($`x x`)',
        '$`c2`.struct($`bd*4, ~ sd, ch*8`.kit())',
        '$`bd sd`.kit().struct($`bd*4, ~ sd, ch*8`.kit())',
        '$`c4 e4`.fast($`1 2`.slow(2)).slow($`2`)',
        '$`c4`.beat($`0,7`, $`<16 8>`)',
        '$`c4 e4`.glide($`0 0.1`)',
        "$`0 2`.scale('c(maj)').trans.out($`0 2`.trans('1'))",
        '$`c4 e4`.trans($arrange([1, $`0`], [1, $`7`]))',
        '$`c4 e4`.shift(-0.5)',
        "$`c4 e4`.shift('0 ~ <0.5 -1>')",
        "$`0 2`.scale('c(maj)').shift.squeeze($`0 1`.shift(1).slow(2))",
    ])('the engine plays %s', (pattern) => {
        const patch = execPatch(`out: ${pattern}`);
        expect(validatePatchGraph(patch)).toEqual([]);
        expect(findModules(patch, '$cycle')).toHaveLength(1);
    });

    test('the engine refuses notes where a pattern of numbers goes', () => {
        expect(() =>
            execPatch("out: $`c4`.fast($`1`.scale('c(maj)'))"),
        ).toThrow(/line 1: .*takes a pattern of numbers/);
        expect(() =>
            execPatch("out: $`c4`.shift($`1`.scale('c(maj)'))"),
        ).toThrow(/line 1: .*takes a pattern of numbers/);
    });

    test.each([
        '$`c4`.fast("c e g")',
        '$`c4`.shift("c e g")',
        '$`c4`.fast($`c e g`)',
        '$`c4`.slow("440hz")',
        '$`c4`.beat("x", 4)',
        '$`c4`.glide($`c4`)',
    ])('the engine refuses %s, whose argument is no number', (pattern) => {
        expect(() => execPatch(`out: ${pattern}`)).toThrow(
            /line 1: .*take numbers/,
        );
    });

    test('.struct / .beat compose with the other pattern builders', () => {
        // .struct on a scale-degree pattern.
        expect(
            findModules(
                execPatch('out: $("0 2 4").scale("C(major)").struct("x ~ x")'),
                '$cycle',
            ).length,
        ).toBe(1);
        // .beat wrapping an arrangement.
        expect(
            findModules(
                execPatch(
                    'out: $arrange([2, $("c4")], [2, $("e4")]).beat(0, 4)',
                ),
                '$cycle',
            ).length,
        ).toBe(1);
        // Chained wrappers in both orders.
        expect(
            findModules(
                execPatch(
                    'out: $("c4 e4").fast(2).struct("x ~ x x").beat("0,2", 4)',
                ),
                '$cycle',
            ).length,
        ).toBe(1);
    });

    test('x is a step that plays as 0', () => {
        expect(() => execPatch('out: $("x ~ x")')).not.toThrow();
    });

    test('$ rejects dropped atom kinds', () => {
        expect(() => execPatch('out: $("m60")')).toThrow(
            /`m60` names a kit hit/,
        );
        expect(() => execPatch('$("module(osc1:out:0)")')).toThrow();
        expect(() => execPatch('$("2v")')).toThrow();
    });

    test('.scale rejects non-integer atoms at patch-graph validation', () => {
        expect(() => execPatch('out: $("1.5").scale("C(major)")')).toThrow(
            /IntervalValue requires integer scale degrees, got 1\.5/,
        );
        expect(() => execPatch('out: $("c4").scale("C(major)")')).toThrow(
            /note names, chords and scales are not allowed under \.scale/,
        );
        expect(() => execPatch('out: $("440hz").scale("C(major)")')).toThrow(
            /Hz atoms are not allowed under \.scale/,
        );
    });

    test('a chord or scale atom plays in a note pattern and is rejected under .scale', () => {
        expect(
            findModules(execPatch('out: $("c3:M7 eb:m7^1%")'), '$cycle').length,
        ).toBe(1);
        expect(() => execPatch('out: $("c:M").scale("C(major)")')).toThrow(
            /chords and scales are not allowed under \.scale/,
        );
        expect(
            findModules(execPatch('out: $("d3(dorian) c:m")'), '$cycle').length,
        ).toBe(1);
        expect(() =>
            execPatch('out: $("d(dorian)").scale("C(major)")'),
        ).toThrow(/scales are not allowed under \.scale/);
        expect(() => execPatch('out: $("c(nope)")')).toThrow(/unknown scale/);
        expect(() => execPatch('out: $("c:maj7")')).toThrow(
            /write `M` for major and `m` for minor/,
        );
    });

    test('a chord or scale literal is one lane per note', () => {
        const semitones = (freq: unknown[]) =>
            freq.map((v) => (typeof v === 'number' ? Math.round(v * 12) : v));
        const [saw] = findModules(execPatch('out: $saw("c3:M7")'), '$saw');
        expect(semitones(saw.params.freq)).toEqual([-12, -8, -5, -1]);
        const [mixed] = findModules(
            execPatch('out: $saw(["c2", "eb:m^1"])'),
            '$saw',
        );
        expect(semitones(mixed.params.freq)).toEqual(['c2', 6, 10, 15]);
        const [scale] = findModules(
            execPatch('out: $saw("d3(dorian)")'),
            '$saw',
        );
        expect(semitones(scale.params.freq)).toEqual([
            -10, -8, -7, -5, -3, -1, 0,
        ]);
        const [buffer] = findModules(
            execPatch('const b = $buffer("c3:M7", 1)'),
            '$buffer',
        );
        expect(buffer.params.input).toHaveLength(4);
        expect(() => execPatch('out: $saw("c3:nope")')).toThrow(
            /"c3:nope": unknown chord/,
        );
    });

    test('pattern accepts mixed numeric, note, and hz atoms', () => {
        const patch = execPatch('out: $("0.5 c4 440hz -1")');
        expect(findModules(patch, '$cycle').length).toBe(1);
    });
});
