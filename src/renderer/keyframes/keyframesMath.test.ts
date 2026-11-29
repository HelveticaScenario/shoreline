import { describe, expect, it } from 'vitest';

import {
    type Curve,
    STRAIGHT,
    convertCurve,
    cubicEase,
    ease,
    quadraticEase,
    resolvePositions,
    valueAt,
} from './keyframesMath';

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

describe('curves', () => {
    // The same cases the engine's track_ tests check.
    const fullBendHalfway = 0.25;

    it('plays a bend as a parabola centred in time', () => {
        expect(ease({ bend: 0, kind: 'bend' }, 0.3)).toBeCloseTo(0.3, 6);
        expect(ease({ bend: 5, kind: 'bend' }, 0.5)).toBeCloseTo(
            fullBendHalfway,
            6,
        );
        expect(ease({ bend: -5, kind: 'bend' }, 0.5)).toBeCloseTo(
            1 - fullBendHalfway,
            6,
        );
        expect(ease({ bend: Number.NaN, kind: 'bend' }, 0.3)).toBeCloseTo(
            0.3,
            6,
        );
    });

    it('follows bezier control points', () => {
        for (const t of [0, 0.1, 0.5, 0.9, 1]) {
            expect(quadraticEase(2.5, 2.5, t)).toBeCloseTo(t, 6);
            expect(cubicEase(0, 0, 5, 5, t)).toBeCloseTo(t, 5);
        }
        const css = (t: number) => cubicEase(2.1, 0, 2.9, 5, t);
        expect(css(0.5)).toBeCloseTo(0.5, 4);
        expect(css(0.25) + css(0.75)).toBeCloseTo(1, 4);
        expect(cubicEase(2.5, 9, 2.5, 9, 0.5)).toBeGreaterThan(1);
    });

    it('converts between forms keeping the shape', () => {
        const quad: Curve = { kind: 'quadratic', x: 4, y: 1 };
        const cubic = convertCurve(quad, 'cubic');
        for (const t of [0.1, 0.4, 0.8]) {
            expect(ease(cubic, t)).toBeCloseTo(ease(quad, t), 5);
        }
        expect(convertCurve(cubic, 'quadratic')).toEqual(quad);
        expect(convertCurve({ bend: 3, kind: 'bend' }, 'quadratic')).toEqual({
            kind: 'quadratic',
            x: 2.5,
            y: 1,
        });
        expect(convertCurve(quad, 'bend')).toEqual({ bend: 3, kind: 'bend' });
        const straight = convertCurve({ bend: 0, kind: 'bend' }, 'cubic');
        for (const t of [0.2, 0.7]) {
            expect(ease(straight, t)).toBeCloseTo(t, 5);
        }
    });

    it('plays each segment with its curve', () => {
        const points = [
            { curve: STRAIGHT, position: 0, value: 0 },
            { curve: STRAIGHT, position: 0.5, value: 0 },
            { curve: STRAIGHT, position: 0.5, value: 4 },
            { curve: STRAIGHT, position: 1, value: 0 },
        ];
        expect(valueAt(points, 0.25, false)).toBe(0);
        expect(valueAt(points, 0.5, false)).toBe(4);
        expect(valueAt(points, 0.75, false)).toBeCloseTo(2);
        expect(valueAt(points, 2, false)).toBe(0);
        expect(valueAt([], 0.5, false)).toBe(0);
    });

    it('wraps from the last keyframe into the first, like the engine', () => {
        const points = [
            { curve: STRAIGHT, position: 0.25, value: 4 },
            { curve: STRAIGHT, position: 0.75, value: 0 },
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
