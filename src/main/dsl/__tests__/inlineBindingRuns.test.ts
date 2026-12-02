import schemas from '@modular/core/schemas.json';
import { describe, expect, test } from 'vitest';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import { type DSLExecutionResult, executePatchScript } from '../executor';
import type { ScopeWithLocation } from '../GraphBuilder';

const run = (source: string) =>
    executePatchScript(source, schemas, {
        sampleRate: 48_000,
        workspaceRoot: '/workspace',
    });

/** The first characters of the source text a runtime location names. */
function textAt(
    source: string,
    at: { line: number; column: number } | undefined,
): string | null {
    if (!at) {
        return null;
    }
    const line = source.split('\n')[at.line - 1];
    const column = at.column - (at.line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0);
    return line.slice(column - 1, column + 5);
}

/** Every position `result` reports, as the source text it names. */
function namedText(source: string, result: DSLExecutionResult) {
    return {
        argumentSpans: result.patch.modules.map((m) =>
            Object.entries(
                ((m.params as Record<string, unknown>).__argument_spans ??
                    {}) as Record<string, { start: number; end: number }>,
            ).map(([name, s]) => [name, source.slice(s.start, s.end)]),
        ),
        callSites: [...result.callSiteSpans].map(([key, call]) => {
            const [line, column] = key.split(':').map(Number);
            const text = textAt(source, { column, line })!;
            // A call ends on the line that holds its start.
            return [text, source.split('\n')[call.endLine - 1].includes(text)];
        }),
        modules: [...result.sourceLocationMap].map(([id, at]) => [
            id,
            textAt(source, at),
        ]),
        outputs: result.outputResolutions.map((r) => textAt(source, r)),
        scopes: (result.patch.scopes as ScopeWithLocation[]).map((s) =>
            textAt(source, s.sourceLocation),
        ),
        sliders: result.sliders.map((s) => textAt(source, s.sourceLocation)),
        meters: ((result.patch.vuMeters ?? []) as VuMeterDef[]).map((m) =>
            textAt(source, m.sourceLocation),
        ),
    };
}

describe('a patch with inline bindings', () => {
    // The same patch, with its inline bindings and written out in evaluation order.
    const bound = [
        'lead: $sine(seq := $`c e g`).amp(level := $slider("level", 0.5, 0, 1)).scope()',
        'bass: $saw(seq).amp(level)',
    ].join('\n');
    const written = [
        'let seq, level;',
        'lead: $sine(seq = $`c e g`).amp(level = $slider("level", 0.5, 0, 1)).scope()',
        'bass: $saw(seq).amp(level)',
    ].join('\n');

    test('runs as the TypeScript it means', () => {
        const strip = (result: DSLExecutionResult) =>
            JSON.stringify(result.patch, (key, value) =>
                key === '__argument_spans' ||
                key === 'argument_span' ||
                key === 'argument_spans' ||
                key === 'sourceLocation'
                    ? undefined
                    : value,
            );
        expect(strip(run(bound))).toBe(strip(run(written)));
    });

    test('reports every position at the text it names', () => {
        expect(namedText(bound, run(bound))).toEqual(
            namedText(written, run(written)),
        );
    });

    test("a mistake's line is the patch's", () => {
        expect(() => run('$sine(a := 1)\n\nmissing.x')).toThrow(/\(line 3\)/);
    });

    test('a refused binding stops the run at its line', () => {
        expect(() => run('$sine(1)\nwhile (a := false) {}')).toThrow(
            /not supported .* yet\. \(line 2\)/,
        );
    });
});
