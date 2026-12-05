import { describe, expect, it } from 'vitest';

import {
    type Curve,
    REACH,
    bendControl,
    controlsOf,
    convertCurve,
    cubicHandle,
    cubicValue,
    curveValue,
    quadraticControl,
    quadraticTo,
    straightCubic,
} from './keyframesCurve';

// The same cases the engine's curve tests check.
describe('curves', () => {
    it('plays a full bend as the parabola t²', () => {
        for (const t of [0.2, 0.5, 0.9]) {
            expect(curveValue({ bend: 5, kind: 'bend' }, 0, 1, t)).toBeCloseTo(
                t * t,
                5,
            );
        }
        const c = bendControl(-5, 0, 1);
        expect(c).toEqual({ time: 0.5, volts: 1 });
    });

    it('reaches across the segment flat, or REACH volts straight up', () => {
        expect(cubicHandle(5, 0, 1, false)).toEqual({ time: 1, volts: 1 });
        const up = cubicHandle(5, 5, 1, false);
        expect(up.time).toBeCloseTo(0, 6);
        expect(up.volts).toBeCloseTo(1 + REACH, 6);
        const back = cubicHandle(2.5, 0, 3, true);
        expect(back.time).toBeCloseTo(0.5, 6);
        expect(cubicHandle(9, 9, 0, false)).toEqual(
            cubicHandle(5, 5, 0, false),
        );
    });

    it('hangs a quadratic from the middle of the line', () => {
        expect(quadraticControl(0, 3, 0, 4)).toEqual({ time: 0.5, volts: 2 });
        expect(quadraticControl(5, 0, 0, 4).volts).toBeCloseTo(2 + REACH, 6);
        expect(quadraticControl(5, 5, 0, 4).volts).toBeCloseTo(2 - REACH, 6);
        expect(
            curveValue({ angle: 0, kind: 'quadratic', length: 5 }, 0, 4, 0.5),
        ).toBeCloseTo(2 + REACH / 2, 5);
    });

    it('plays flat handles 0.42 long as CSS ease-in-out', () => {
        const curve: Curve = { a1: 0, a2: 0, kind: 'cubic', l1: 2.1, l2: 2.1 };
        const e = (t: number) => curveValue(curve, 0, 1, t);
        expect(e(0.5)).toBeCloseTo(0.5, 4);
        expect(e(0.25) + e(0.75)).toBeCloseTo(1, 4);
        expect(e(0.1)).toBeLessThan(0.1);
    });

    it('bulges a flat segment with its handles', () => {
        const [c1, c2] = controlsOf(
            { a1: 5, a2: 5, kind: 'cubic', l1: 5, l2: 5 },
            2,
            2,
        );
        expect(cubicValue(c1, c2, 2, 2, 0.5)).toBeCloseTo(2 + 0.75 * REACH, 4);
    });

    it('draws no curve as a straight cubic, capped to its reach', () => {
        for (const [from, to] of [
            [0, 1],
            [-5, 5],
        ]) {
            const straight = straightCubic(from, to);
            for (const t of [0.2, 0.6]) {
                expect(curveValue(straight, from, to, t)).toBeCloseTo(
                    from + (to - from) * t,
                    4,
                );
            }
        }
    });

    it('caps a quadratic dragged past its reach', () => {
        const far = quadraticTo({ time: 0.5, volts: 20 }, 0, 0);
        expect(far).toEqual({ angle: 0, kind: 'quadratic', length: 5 });
    });

    it('converts between forms keeping the shape', () => {
        const quad: Curve = { angle: 1, kind: 'quadratic', length: 3 };
        const cubic = convertCurve(quad, 'cubic', 0, 2);
        for (const t of [0.1, 0.4, 0.8]) {
            expect(curveValue(cubic, 0, 2, t)).toBeCloseTo(
                curveValue(quad, 0, 2, t),
                4,
            );
        }
        const back = convertCurve(cubic, 'quadratic', 0, 2);
        expect(back.kind).toBe('quadratic');
        if (back.kind === 'quadratic') {
            expect(back.length).toBeCloseTo(3, 4);
            expect(back.angle).toBeCloseTo(1, 4);
        }
        const bend = convertCurve({ bend: 3, kind: 'bend' }, 'quadratic', 0, 4);
        expect(curveValue(bend, 0, 4, 0.3)).toBeCloseTo(
            curveValue({ bend: 3, kind: 'bend' }, 0, 4, 0.3),
            4,
        );
    });
});
