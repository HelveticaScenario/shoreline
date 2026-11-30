import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { desugarInlineBindings } from '../../../shared/dsl/inlineBindings';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { PatchPositions } from '../patchPositions';

const positionsOf = (source: string) =>
    new PatchPositions(desugarInlineBindings(ts, source), source);

describe('PatchPositions', () => {
    const source = 'out: $sine(seq := $`c e`).amp($perc(seq))';
    const positions = positionsOf(source);
    const run = 'const seq = $`c e`;\nout: $sine(seq).amp($perc(seq))';

    test('the patch runs hoisted', () => {
        expect(positions.identity).toBe(false);
    });

    test('a copied offset reads as the text it copies', () => {
        expect(positions.offset(run.indexOf('$perc'))).toBe(
            source.indexOf('$perc'),
        );
        expect(positions.offset(run.indexOf('$`c e`'))).toBe(
            source.indexOf('$`c e`'),
        );
    });

    test("a hoisted const reads as its binding's name", () => {
        expect(positions.offset(0)).toBe(source.indexOf('seq'));
    });

    test('a span keeps its patch text', () => {
        const start = run.indexOf('$`c e`');
        const span = positions.span(start, start + 6);
        expect(source.slice(span.start, span.end)).toBe('$`c e`');
    });

    test('a runtime line and column read as the patch line and column', () => {
        const column = run.split('\n')[1].indexOf('$perc') + 1;
        expect(positions.location(2, column)).toEqual({
            column: source.indexOf('$perc') + 1 + FIRST_LINE_COLUMN_OFFSET,
            line: 1,
        });
        expect(
            positions.location(1, 1 + FIRST_LINE_COLUMN_OFFSET + 12),
        ).toEqual({
            column: source.indexOf('$`c e`') + 1 + FIRST_LINE_COLUMN_OFFSET,
            line: 1,
        });
    });

    test('a later line keeps its own column', () => {
        const later = positionsOf("$sine(a := 1)\n  out: $saw('c3')");
        // Runs as `const a = 1;\n$sine(a)\n  out: $saw('c3')`.
        expect(later.location(3, 8)).toEqual({ column: 8, line: 2 });
    });

    test('a patch without bindings is the identity', () => {
        expect(positionsOf("out: $sine('c3')").identity).toBe(true);
    });
});
