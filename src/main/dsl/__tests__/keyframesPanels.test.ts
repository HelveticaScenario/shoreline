/**
 * Tests for keyframe editor emission and for the keyframe entry and curve
 * forms the DSL hands the engine.
 */

import { describe, expect, test } from 'vitest';
import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { type DSLExecutionResult, executePatchScript } from '../executor';

function exec(source: string): DSLExecutionResult {
    return executePatchScript(source, schemas, {
        sampleRate: 48_000,
        workspaceRoot: '/workspace',
    });
}

function textAt(source: string, loc: { line: number; column: number }) {
    const line = source.split('\n')[loc.line - 1];
    const column =
        loc.line === 1 ? loc.column - FIRST_LINE_COLUMN_OFFSET : loc.column;
    return line.slice(column - 1);
}

function keyframesParams(result: DSLExecutionResult) {
    return result.patch.modules
        .filter((m) => m.moduleType === '$keyframes')
        .map((m) => m.params);
}

describe('keyframes panels', () => {
    test('a panel sits at each $keyframes callee unless ui: false', () => {
        const source = `const level = $keyframes([0, 5, 2])
const other = $keyframes([0, 1], { ui: false })
out: $sine('c4').amp(level).amp(other)`;
        const result = exec(source);
        expect(result.keyframesPanels).toHaveLength(1);
        const [panel] = result.keyframesPanels;
        expect(panel.key).toBe(`keyframes:${panel.moduleId}`);
        expect(panel.sourceLocation).toEqual(panel.zoneLocation);
        expect(textAt(source, panel.sourceLocation!)).toMatch(
            /^\$keyframes\(\[0, 5, 2\]/,
        );
    });

    test('a panel on a track sits at its $keyframes callee', () => {
        const source = `out: $sine('c4').amp($keyframes([0, 5, 2]))`;
        const [panel] = exec(source).keyframesPanels;
        expect(textAt(source, panel.sourceLocation!)).toMatch(
            /^\$keyframes\(\[0, 5, 2\]/,
        );
        expect(textAt(source, panel.zoneLocation!)).toMatch(/^\$keyframes/);
    });

    test('a shared call site keeps its zone but edits no code', () => {
        const source = `const make = () => $keyframes([0, 1])
out: $sine('c4').amp(make()).amp(make())`;
        const result = exec(source);
        expect(result.keyframesPanels).toHaveLength(2);
        for (const panel of result.keyframesPanels) {
            expect(panel.zoneLocation).toBeDefined();
            expect(panel.sourceLocation).toBeUndefined();
        }
    });

    test('$cross shows no panel', () => {
        const result = exec(`out: $sine('c4').amp($cross(3, 0.5))`);
        expect(result.keyframesPanels).toHaveLength(0);
    });
});

describe('keyframe curves', () => {
    function valid(source: string) {
        const result = exec(source);
        expect(validatePatchGraph(result.patch)).toEqual([]);
        return keyframesParams(result)[0];
    }

    test('every curve form reaches the engine', () => {
        const params = valid(`const lfo = $sine('1hz')
out: $sine('c4').amp($keyframes([
  [0, null, 2],
  [1, undefined, [lfo, 4]],
  [2, 0.5, [1, 2]],
  [3, 0.5],
  [4, 0.9, lfo],
  5,
]))`);
        const frames = params.keyframes as unknown[][];
        expect(frames[0]).toEqual([0, null, [2]]);
        expect(frames[1][1]).toBeNull();
        expect(frames[2]).toEqual([2, 0.5, [1, 2]]);
        expect(frames[3]).toEqual([3, 0.5]);
    });

    test('a many-lane bend wraps so it reads as a bend per lane', () => {
        const params = valid(
            `out: $sine('c4').amp($keyframes([[0, null, $sine(['1hz', '2hz'])], 4]))`,
        );
        const curve = (params.keyframes as unknown[][])[0][2] as unknown[];
        expect(curve).toHaveLength(1);
        expect((curve[0] as unknown[]).length).toBe(2);
    });

    test('$cross puts its curve on every keyframe', () => {
        const params = valid(
            `out: $sine('c4').amp($cross(3, 0.5, [0, 5], [2, 3]))`,
        );
        const frames = params.keyframes as unknown[][];
        expect(frames.map((f) => f[2])).toEqual([
            [2, 3],
            [2, 3],
            [2, 3],
        ]);
        expect(params.curve).toBeUndefined();
    });
});

describe('keyframe entries', () => {
    test('a bare value goes to the engine as a one-element tuple', () => {
        const [params] = keyframesParams(
            exec(`out: $sine('c4').amp($keyframes([0, ['c3', 0.5], 2]))`),
        );
        expect(params.keyframes).toEqual([[0], ['c3', 0.5], [2]]);
    });

    test('a many-lane collection stays one keyframe', () => {
        const [params] = keyframesParams(
            exec(`out: $sine('c4').amp($keyframes([$sine(['c4', 'e4']), 1]))`),
        );
        const [first, second] = params.keyframes as unknown[][];
        expect(first).toHaveLength(1);
        expect(Array.isArray(first[0])).toBe(true);
        expect((first[0] as unknown[]).length).toBe(2);
        expect(second).toEqual([1]);
    });
});
