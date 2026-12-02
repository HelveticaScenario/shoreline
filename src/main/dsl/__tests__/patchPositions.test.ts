import { describe, expect, test } from 'vitest';
import { lowerShoreline, parseShoreline } from '@shoreline/lang';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { PatchPositions } from '../patchPositions';

function positionsOf(source: string) {
    const parsed = parseShoreline(source, { recover: true });
    const lowered = lowerShoreline(parsed, 'runtime');
    return {
        lowered,
        positions: new PatchPositions({
            jsCode: lowered.code,
            loweredCode: lowered.code,
            originalSource: source,
            segments: lowered.segments,
            trackCallSpans: lowered.trackCallSpans,
        }),
    };
}

describe('PatchPositions', () => {
    const source = 'out: $sine(seq := $`c e`).amp($perc(seq))';
    const { lowered, positions } = positionsOf(source);
    const run = lowered.code;

    test('the patch runs lowered', () => {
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

    test('a hoisted let binding reads as its binding name', () => {
        const declOffset = run.indexOf('seq');
        expect(positions.offset(declOffset)).toBe(source.indexOf('seq'));
    });

    test('a span keeps its patch text', () => {
        const start = run.indexOf('$`c e`');
        const span = positions.span(start, start + 6);
        expect(source.slice(span.start, span.end)).toBe('$`c e`');
    });

    test('a runtime line and column read as the patch line and column', () => {
        const runLines = run.split('\n');
        const percLineIdx = runLines.findIndex((l) => l.includes('$perc'));
        const percCol = runLines[percLineIdx].indexOf('$perc') + 1;
        const shift = percLineIdx === 0 ? FIRST_LINE_COLUMN_OFFSET : 0;
        expect(positions.location(percLineIdx + 1, percCol + shift)).toEqual({
            column: source.indexOf('$perc') + 1 + FIRST_LINE_COLUMN_OFFSET,
            line: 1,
        });
    });

    test('a later line keeps its own column', () => {
        const src = "$sine(a := 1)\n  $saw('c3')";
        const { lowered: l2, positions: p2 } = positionsOf(src);
        const lines = l2.code.split('\n');
        const sawLine = lines.findIndex((l) => l.includes('$saw'));
        const sawCol = lines[sawLine].indexOf('$saw') + 1;
        expect(p2.location(sawLine + 1, sawCol)).toEqual({
            column: 3,
            line: 2,
        });
    });

    test('a plain patch without labels or bindings is the identity', () => {
        expect(positionsOf("const x = $sine('c3')").positions.identity).toBe(
            true,
        );
    });
});
