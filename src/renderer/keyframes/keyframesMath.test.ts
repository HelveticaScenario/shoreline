import { describe, expect, it } from 'vitest';

import { straightCubic } from './keyframesCurve';
import { resolvePositions, valueAt } from './keyframesMath';

describe('resolvePositions', () => {
    it('spaces untimed keyframes like the engine', () => {
        expect(resolvePositions([null, null, null, null])).toEqual([
            0,
            1 / 3,
            2 / 3,
            1,
        ]);
        expect(resolvePositions([null, 0.5, null, null])).toEqual([
            0, 0.5, 0.75, 1,
        ]);
        expect(resolvePositions([0.2, null, 0.4])[1]).toBeCloseTo(0.3);
        expect(resolvePositions([null])).toEqual([0]);
        expect(resolvePositions([0.7])).toEqual([0.7]);
        expect(resolvePositions([])).toEqual([]);
    });
});

describe('valueAt', () => {
    const straight = (from: number, to: number) => straightCubic(from, to);

    it('plays each segment with its curve, jumping where two share a time', () => {
        const points = [
            { curve: straight(0, 0), position: 0, value: 0 },
            { curve: straight(0, 4), position: 0.5, value: 0 },
            { curve: straight(4, 0), position: 0.5, value: 4 },
            { curve: straight(0, 0), position: 1, value: 0 },
        ];
        expect(valueAt(points, 0.25, false)).toBeCloseTo(0, 5);
        expect(valueAt(points, 0.5, false)).toBeCloseTo(4, 5);
        expect(valueAt(points, 0.75, false)).toBeCloseTo(2, 4);
        expect(valueAt(points, 2, false)).toBe(0);
        expect(valueAt([], 0.5, false)).toBe(0);
    });

    it('wraps from the last keyframe into the first, like the engine', () => {
        const points = [
            { curve: straight(4, 0), position: 0.25, value: 4 },
            { curve: straight(0, 4), position: 0.75, value: 0 },
        ];
        expect(valueAt(points, 0, true)).toBeCloseTo(2, 4);
        expect(valueAt(points, 0.125, true)).toBeCloseTo(3, 4);
        expect(valueAt(points, 0.875, true)).toBeCloseTo(1, 4);
        expect(valueAt(points, 0.125, false)).toBe(4);
        const bent = [
            points[0],
            { ...points[1], curve: { bend: 5, kind: 'bend' as const } },
        ];
        expect(valueAt(bent, 0, true)).toBeCloseTo(1, 4);
    });
});
