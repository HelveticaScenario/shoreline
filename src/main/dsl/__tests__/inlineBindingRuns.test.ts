import { describe, expect, test } from 'vitest';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import type { DSLExecutionResult } from '../executor';
import { argumentTexts, runPatch, wordAt } from './runPatch';
import type { ScopeWithLocation } from '../GraphBuilder';

describe('a patch with inline bindings', () => {
    // The same patch, with its inline bindings and written out in evaluation order.
    const bound = [
        'lead: $sine(seq := $`c e g`).amp($perc(seq)).amp(level := $slider("level", 0.5, 0, 1)).scope()',
    ].join('\n');
    const written = [
        'lead: (() => { let seq, level; return $sine(seq = $`c e g`).amp($perc(seq)).amp(level = $slider("level", 0.5, 0, 1)).scope(); })()',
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
        expect(strip(runPatch(bound))).toBe(strip(runPatch(written)));
    });

    test('reports every position at the text it names', () => {
        const result = runPatch(bound);
        /** The line and word of the patch at a position, or 'none'. */
        const at = (place?: { line: number; offset: number }) =>
            place ? `${place.line} ${wordAt(bound, place.offset)}` : 'none';
        expect(
            Object.fromEntries(
                [...result.sourceLocationMap].map(([id, place]) => [
                    id,
                    at(place),
                ]),
            ),
        ).toEqual({
            'lead/$amp-1': '1 amp',
            'lead/$amp-2': '1 amp',
            'lead/$cycle-1': '1 `',
            'lead/$perc-1': '1 $perc',
            'lead/$sine-1': '1 $sine',
            '__slider_lead/level': '1 $slider',
        });
        const scopes = result.patch.scopes as ScopeWithLocation[];
        expect(scopes.map((s) => at(s.sourceLocation))).toEqual(['1 scope']);
        expect(result.sliders.map((s) => at(s.sourceLocation))).toEqual([
            '1 $slider',
        ]);
        const meters = result.patch.vuMeters as unknown as VuMeterDef[];
        expect(meters.map((m) => at(m.sourceLocation))).toEqual([
            '1 lead',
            'none',
        ]);
        expect(argumentTexts(bound)).toEqual(['`c e g`']);
    });

    test('a refused binding stops the run at its line', () => {
        expect(() =>
            runPatch('const _ = (() => {\nwhile (a := false) {}\n})()'),
        ).toThrow(/not supported .* yet\. \(line 2\)/);
    });
});
