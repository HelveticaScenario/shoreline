/** A pattern's $cycle carries the document spans the editor highlights as it plays. */

import { isKind } from '../miniNotation/__tests__/kinds';
import { describe, expect, test } from 'vitest';
import { execPatch, findModules } from './patchQueries';

describe('pattern highlight spans', () => {
    test('.cycle() matches $cycle(pattern) and keeps highlight spans', () => {
        const stripSpans = (params: unknown) =>
            JSON.parse(
                JSON.stringify(params, (k, v) =>
                    k === 'argument_span' || k === '__argument_spans'
                        ? undefined
                        : v,
                ),
            );
        const viaMethod = execPatch('$("c4 e4").cycle()');
        const viaFactory = execPatch('$cycle($("c4 e4"))');
        const [a] = findModules(viaMethod, '$cycle');
        const [b] = findModules(viaFactory, '$cycle');
        expect(stripSpans(a.params)).toEqual(stripSpans(b.params));
        expect(
            (a.params as { pattern: { argument_span?: unknown } }).pattern
                .argument_span,
        ).toEqual({ start: 2, end: 9 });
    });

    test('a tagged $ template keeps its highlight spans', () => {
        const source =
            'const root = "c4"\n' +
            'const seq = $`${root} e4`.fast("2 4")\nout: seq';
        const [cycle] = findModules(execPatch(source), '$cycle');
        const { pattern } = cycle.params;
        if (!isKind(pattern, 'FastPattern')) {
            throw new Error('expected a FastPattern');
        }
        const [inner, factor] = pattern.argument_spans;
        expect(source.slice(inner.start, inner.end)).toBe('`${root} e4`');
        expect(source.slice(factor.start, factor.end)).toBe('"2 4"');
    });

    test('.struct captures the bool pattern argument span for highlighting', () => {
        // The bool pattern string is its own highlightable source: the
        // analyzer registers it under `boolPattern`, and the runtime carries
        // it as argument_spans[1] — parallel to the Rust per_source
        // [inner, bool_pattern].
        const source =
            'const pat = $("c4 e4").struct("x ~ x x")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'StructPattern')).toBe(true);
        if (!isKind(pattern, 'StructPattern')) return;
        expect(pattern.argument_spans.length).toBe(2);
        const boolSpan = pattern.argument_spans[1];
        expect(boolSpan).not.toEqual({ start: 0, end: 0 });
        expect(
            source.slice(boolSpan.start, boolSpan.end).includes('x ~ x x'),
        ).toBe(true);
        const innerSpan = pattern.argument_spans[0];
        expect(
            source.slice(innerSpan.start, innerSpan.end).includes('c4 e4'),
        ).toBe(true);
    });

    test('.beat captures string t and div argument spans for highlighting', () => {
        const source =
            'const pat = $("c2").beat("0,7", "<16 8>")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'BeatPattern')).toBe(true);
        if (!isKind(pattern, 'BeatPattern')) return;
        // Spans flatten as [inner, t, div] — matching the Rust per_source order.
        expect(pattern.argument_spans.length).toBe(3);
        const tSpan = pattern.argument_spans[1];
        expect(source.slice(tSpan.start, tSpan.end).includes('0,7')).toBe(true);
        const divSpan = pattern.argument_spans[2];
        expect(
            source.slice(divSpan.start, divSpan.end).includes('<16 8>'),
        ).toBe(true);
    });

    test('.glide captures a string glide argument span for highlighting', () => {
        const source =
            'const pat = $("c4 e4").glide("0 0.25")\n' +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const pattern = findModules(patch, '$cycle')[0].params.pattern;
        expect(isKind(pattern, 'GlidePattern')).toBe(true);
        if (!isKind(pattern, 'GlidePattern')) return;
        // Spans flatten as [inner, glide] — matching the Rust per_source order.
        expect(pattern.argument_spans.length).toBe(2);
        const innerSpan = pattern.argument_spans[0];
        expect(
            source.slice(innerSpan.start, innerSpan.end).includes('c4 e4'),
        ).toBe(true);
        const glideSpan = pattern.argument_spans[1];
        expect(
            source.slice(glideSpan.start, glideSpan.end).includes('0 0.25'),
        ).toBe(true);
    });

    test('.scale(...).trans(...) wire payload preserves chain RHS argument_spans[1]', () => {
        // The chain RHS span is captured by the analyzer and carried
        // through to the TransPattern wire payload as
        // argument_spans[1], pointing at the literal '0 5' in the user
        // source so editor highlighting can follow it.
        const source =
            "const pat = $('0 1 2 3').scale('c(maj)').trans('0 5')\n" +
            'const seq = $cycle(pat)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        // The pattern lives on $cycle.pattern as an opaque wire payload.
        const pattern = cycles[0].params.pattern as {
            __kind: string;
            rhs: { source: string };
            mode: string;
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.__kind).toBe('TransPattern');
        expect(pattern.rhs.source).toBe('0 5');
        expect(pattern.mode).toBe('in');

        // One span per source: the degrees, then the RHS.
        expect(pattern.argument_spans.length).toBe(2);

        // argument_spans[1] should bracket the '0 5' literal in the
        // original source string (including surrounding quotes is fine
        // either way as long as the substring it points at contains
        // '0 5').
        const rhsSpan = pattern.argument_spans[1];
        expect(rhsSpan).toBeDefined();
        expect(typeof rhsSpan.start).toBe('number');
        expect(typeof rhsSpan.end).toBe('number');
        expect(rhsSpan.end).toBeGreaterThan(rhsSpan.start);

        // The span must NOT be the {0, 0} fallback used when the
        // analyzer fails to locate the chain RHS.
        expect(rhsSpan).not.toEqual({ start: 0, end: 0 });

        // The slice of the source the span points at should contain
        // the literal RHS pattern characters '0 5'.
        const slice = source.slice(rhsSpan.start, rhsSpan.end);
        expect(slice.includes('0 5')).toBe(true);
    });

    describe('non-scale .trans(...) wire payload', () => {
        const source =
            "const pat = $('c4 e4').trans('0 7')\n" +
            'const seq = $cycle(pat)\n' +
            'out: seq';

        /** The pattern `$cycle` plays in `source`. */
        const transPayload = () =>
            findModules(execPatch(source), '$cycle')[0].params.pattern as {
                __kind: string;
                argument_spans: Array<{ start: number; end: number }>;
            };

        test('is a TransPattern', () => {
            expect(transPayload().__kind).toBe('TransPattern');
        });

        test('has one span per source', () => {
            expect(transPayload().argument_spans.length).toBe(2);
        });

        test('spans the pattern literal first', () => {
            const [lhsSpan] = transPayload().argument_spans;
            expect(source.slice(lhsSpan.start, lhsSpan.end)).toContain('c4 e4');
        });

        test('spans the RHS literal second', () => {
            const [, rhsSpan] = transPayload().argument_spans;
            expect(source.slice(rhsSpan.start, rhsSpan.end)).toContain('0 7');
        });
    });

    test('scale chain on a const-bound pattern captures RHS argument_spans', () => {
        // A `.trans` link on a pattern stored in a const resolves its chain
        // root back to `$(...)`, so the analyzer registers the RHS literal
        // span and the editor highlights it.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const p2 = p1.trans('0,2')\n" +
            'const seq = $cycle(p2)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.__kind).toBe('TransPattern');
        expect(pattern.argument_spans.length).toBe(2);

        const rhsSpan = pattern.argument_spans[1];
        expect(rhsSpan).not.toEqual({ start: 0, end: 0 });
        expect(rhsSpan.end).toBeGreaterThan(rhsSpan.start);
        expect(source.slice(rhsSpan.start, rhsSpan.end).includes('0,2')).toBe(
            true,
        );
    });

    test('scale nested chain on a const-bound pattern captures every RHS span', () => {
        // Multi-link chain (`.trans(...).trans.squeeze(...)`) rooted at a const
        // pattern, applied inline inside `$cycle`. Every chained RHS literal
        // must get a real span, not the {0,0} fallback.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const seq = $cycle(p1.trans('7').trans.squeeze('<0 1 2 3>*2'))\n" +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.__kind).toBe('TransPattern');
        expect(pattern.argument_spans.length).toBe(3);

        const subSpan = pattern.argument_spans[1];
        const squeezeSpan = pattern.argument_spans[2];
        for (const span of [subSpan, squeezeSpan]) {
            expect(span).not.toEqual({ start: 0, end: 0 });
            expect(span.end).toBeGreaterThan(span.start);
        }
        expect(source.slice(subSpan.start, subSpan.end).includes('7')).toBe(
            true,
        );
        expect(
            source
                .slice(squeezeSpan.start, squeezeSpan.end)
                .includes('<0 1 2 3>*2'),
        ).toBe(true);
    });

    test('scale chain rooted in a const-of-const resolves through both', () => {
        // The chain root walk must recurse through multiple const hops:
        // p2 derives from p1, p3 chains off p2.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const p2 = p1.trans('0,2')\n" +
            "const p3 = p2.trans('1')\n" +
            'const seq = $cycle(p3)\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            argument_spans: Array<{ start: number; end: number }>;
        };
        expect(pattern.argument_spans.length).toBe(3);
        const lastSpan = pattern.argument_spans[2];
        expect(lastSpan).not.toEqual({ start: 0, end: 0 });
        expect(source.slice(lastSpan.start, lastSpan.end).includes('1')).toBe(
            true,
        );
    });

    test('const-bound chain populates $cycle __argument_spans per source', () => {
        // End-to-end: the renderer highlights by combining the module's
        // `__argument_spans['pattern.<i>']` (document offsets) with the
        // Rust-emitted `param_spans['pattern.<i>']`. Before the fix, only
        // `pattern.0` was emitted for a const-bound chain, so only the first
        // source highlighted. Assert every source's offset is present and
        // brackets the right literal.
        const source =
            "const p1 = $('0 1 2 3').scale('c(maj)')\n" +
            "const seq = $cycle(p1.trans('7').trans.squeeze('<0 1 2 3>*2'))\n" +
            'out: seq';
        const patch = execPatch(source);
        const cycle = findModules(patch, '$cycle')[0];
        const argSpans = (
            cycle.params as {
                __argument_spans?: Record<
                    string,
                    { start: number; end: number }
                >;
            }
        ).__argument_spans;
        expect(argSpans).toBeDefined();

        const expected: Record<string, string> = {
            'pattern.0': '0 1 2 3',
            'pattern.1': '7',
            'pattern.2': '<0 1 2 3>*2',
        };
        for (const [key, literal] of Object.entries(expected)) {
            const span = argSpans?.[key];
            expect(span, `missing ${key}`).toBeDefined();
            expect(source.slice(span!.start, span!.end).includes(literal)).toBe(
                true,
            );
        }
    });

    test('.scale accepts a reassigned string variable as source', () => {
        // `$cycle($(pat).scale(key))` with a reassigned `pat` must consume the
        // variable's runtime (last-assigned) value.
        const source =
            "const key = 'c(maj)'\n" +
            "let pat = '<0 2 4>*16'\n" +
            "pat = '<0 2 <4!2 5>>*16'\n" +
            'const seq = $cycle($(pat).scale(key))\n' +
            'out: seq';
        const patch = execPatch(source);
        const cycles = findModules(patch, '$cycle');
        expect(cycles.length).toBe(1);

        const pattern = cycles[0].params.pattern as {
            __kind: string;
            pattern: { source: string };
        };
        expect(pattern.__kind).toBe('ScalePattern');
        // The last assignment wins — $ parsed the reassigned value.
        expect(pattern.pattern.source).toBe('<0 2 <4!2 5>>*16');
    });
});
