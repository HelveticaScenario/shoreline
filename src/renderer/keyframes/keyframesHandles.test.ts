import { describe, expect, it } from 'vitest';

import {
    makeGeometry,
    positionToX,
    voltsToY,
    yToVolts,
} from './keyframesCanvas';
import {
    curveForHandle,
    curveHandles,
    hitHandle,
    linkedCurve,
    viewRange,
} from './keyframesHandles';
import { type Curve, STRAIGHT, ease } from './keyframesMath';
import type { KeyframeView } from './keyframesModel';

const g = makeGeometry(440, 150);

function point(position: number, value: number, curve: Curve): KeyframeView {
    return {
        curve,
        curveLocked: false,
        driven: false,
        position,
        shared: true,
        timed: true,
        value,
    };
}

const END = point(1, 4, STRAIGHT);

describe('curve handles', () => {
    it('puts a bend handle on the curve halfway along', () => {
        for (const bend of [0, 3, -5]) {
            const curve: Curve = { bend, kind: 'bend' };
            const [h] = curveHandles(g, [point(0, 0, curve), END], false);
            expect(h.kind).toBe('bend');
            expect(h.anchors).toEqual([]);
            // A quadratic passes its handle point at s = 0.5; at that time
            // the curve's value is the handle's.
            const t =
                (h.x - positionToX(g, 0)) /
                (positionToX(g, 1) - positionToX(g, 0));
            expect(yToVolts(g, h.y)).toBeCloseTo(4 * ease(curve, t), 4);
        }
    });

    it('puts control points on stalks from their keyframes', () => {
        const [q] = curveHandles(
            g,
            [point(0, 0, { kind: 'quadratic', x: 5, y: 0 }), END],
            false,
        );
        expect(q.kind).toBe('control');
        expect(q.x).toBeCloseTo(positionToX(g, 1));
        expect(yToVolts(g, q.y)).toBeCloseTo(0);
        expect(q.anchors).toHaveLength(2);
        const [start, end] = curveHandles(
            g,
            [point(0, 0, { kind: 'cubic', x1: 1, x2: 4, y1: -2, y2: 7 }), END],
            false,
        );
        expect([start.kind, end.kind]).toEqual(['start', 'end']);
        expect(yToVolts(g, start.y)).toBeCloseTo(-1.6);
        expect(start.anchors).toEqual([
            { x: positionToX(g, 0), y: voltsToY(g, 0) },
        ]);
        expect(end.anchors).toEqual([
            { x: positionToX(g, 1), y: voltsToY(g, 4) },
        ]);
    });

    it('gives cable-driven segments no handle', () => {
        const locked = point(0, 0, { bend: 1, kind: 'bend' });
        locked.curveLocked = true;
        expect(curveHandles(g, [locked, END], false)).toEqual([]);
    });

    it('drags each handle back to the curve it came from', () => {
        for (const curve of [
            { bend: 3, kind: 'bend' },
            { bend: -4.5, kind: 'bend' },
            { kind: 'quadratic', x: 1.5, y: 6 },
            { kind: 'cubic', x1: 1, x2: 3.5, y1: -2, y2: 4 },
        ] as Curve[]) {
            const points = [point(0, 1, curve), END];
            for (const h of curveHandles(g, points, false)) {
                const back = curveForHandle(g, points, h, h.x, h.y);
                for (const [key, value] of Object.entries(curve)) {
                    const got = (back as Record<string, unknown>)[key];
                    if (typeof value === 'number') {
                        expect(got as number).toBeCloseTo(value, 4);
                    } else {
                        expect(got).toBe(value);
                    }
                }
            }
        }
    });

    it('clamps a control point to its segment and overshoot', () => {
        const points = [point(0, 0, { kind: 'quadratic', x: 2, y: 2 }), END];
        const far = curveForHandle(
            g,
            points,
            { index: 0, kind: 'control', shift: 0 },
            positionToX(g, 2),
            voltsToY(g, 5),
        );
        expect(far).toEqual({ kind: 'quadratic', x: 5, y: 6.25 });
    });

    it('finds the nearest handle under the pointer', () => {
        const handles = curveHandles(g, [point(0, 0, STRAIGHT), END], false);
        const [h] = handles;
        expect(hitHandle(handles, h.x + 3, h.y - 3)).toBe(h);
        expect(hitHandle(handles, h.x + 30, h.y)).toBeNull();
    });
});

describe('handles in view', () => {
    it('stretches the view to take in handles past -5..5', () => {
        const curve: Curve = { kind: 'quadratic', x: 2.5, y: 10 };
        const points = [point(0, 0, curve), END];
        // y 10 is twice the rise of 4 V: 8 V.
        expect(viewRange([points], false)).toEqual([-5, 8]);
        expect(viewRange([[point(0, 0, STRAIGHT), END]], false)).toEqual([
            -5, 5,
        ]);
        const wide = makeGeometry(440, 150, viewRange([points], false));
        const [h] = curveHandles(wide, points, false);
        expect(yToVolts(wide, h.y)).toBeCloseTo(8);
        expect(h.y).toBeGreaterThanOrEqual(wide.top);
    });

    it("draws the wrap segment's handles a loop earlier", () => {
        const points = [
            point(0.2, 0, STRAIGHT),
            point(0.6, 4, { kind: 'cubic', x1: 1, x2: 4, y1: 1, y2: 4 }),
        ];
        const width = g.right - g.left;
        const wrapped = curveHandles(g, points, true).filter(
            (h) => h.index === 1,
        );
        expect(wrapped).toHaveLength(2);
        const end = wrapped.find((h) => h.kind === 'end')!;
        // The wrap segment runs 0.6 → 1.2; its end handle at 4/5 of the way
        // lands at 1.08, drawn at 0.08.
        expect(end.shift).toBeCloseTo(width);
        expect(end.x).toBeCloseTo(positionToX(g, 0.08));
        expect(end.anchors[0].x).toBeCloseTo(positionToX(g, 0.2));
        const back = curveForHandle(g, points, end, end.x, end.y);
        expect(back).toMatchObject({ x2: 4, y2: 4 });
        expect(curveHandles(g, points, false).some((h) => h.index === 1)).toBe(
            false,
        );
    });

    it('links the first segment to the wrap segment across the loop', () => {
        const cubic: Curve = { kind: 'cubic', x1: 1, x2: 4, y1: 1, y2: 4 };
        const points = [point(0.2, 0, cubic), point(0.6, 4, cubic)];
        const moved: Curve = { ...cubic, x1: 2, y1: 0 } as Curve;
        const linked = linkedCurve(
            g,
            points,
            true,
            { index: 0, kind: 'start' },
            moved,
            false,
        );
        expect(linked?.index).toBe(1);
        expect(
            linkedCurve(
                g,
                points,
                false,
                { index: 0, kind: 'start' },
                moved,
                false,
            ),
        ).toBeNull();
    });
});

describe('linked cubic handles', () => {
    // Two cubics meeting at keyframe 1, which sits at (0.5, 4).
    const left: Curve = { kind: 'cubic', x1: 1, x2: 4, y1: 1, y2: 4 };
    const right: Curve = { kind: 'cubic', x1: 1, x2: 4, y1: 1, y2: 4 };
    const points = [
        point(0, 0, left),
        point(0.5, 4, right),
        point(1, 0, STRAIGHT),
    ];
    const pivot = { x: positionToX(g, 0.5), y: voltsToY(g, 4) };
    const at = (index: number, kind: 'start' | 'end', curve: Curve) =>
        curveHandles(
            g,
            points.map((p, i) => (i === index ? { ...p, curve } : p)),
            false,
        ).find((h) => h.index === index && h.kind === kind)!;

    it('turns the neighbour to point straight away, at its own length', () => {
        const moved: Curve = { ...right, x1: 2, y1: 0 } as Curve;
        const linked = linkedCurve(
            g,
            points,
            false,
            { index: 1, kind: 'start' },
            moved,
            false,
        )!;
        expect(linked.index).toBe(0);
        const a = at(1, 'start', moved);
        const b = at(0, 'end', linked.curve);
        // Unit directions from the keyframe point exactly opposite ways.
        const unit = (h: { x: number; y: number }) => {
            const len = Math.hypot(h.x - pivot.x, h.y - pivot.y);
            return { x: (h.x - pivot.x) / len, y: (h.y - pivot.y) / len };
        };
        expect(unit(b).x).toBeCloseTo(-unit(a).x, 4);
        expect(unit(b).y).toBeCloseTo(-unit(a).y, 4);
        const before = at(0, 'end', left);
        expect(Math.hypot(b.x - pivot.x, b.y - pivot.y)).toBeCloseTo(
            Math.hypot(before.x - pivot.x, before.y - pivot.y),
            4,
        );
    });

    it('mirrors the length too with Shift', () => {
        const moved: Curve = { ...right, x1: 1.5, y1: 1 } as Curve;
        const linked = linkedCurve(
            g,
            points,
            false,
            { index: 1, kind: 'start' },
            moved,
            true,
        )!;
        const a = at(1, 'start', moved);
        const b = at(0, 'end', linked.curve);
        expect(b.x - pivot.x).toBeCloseTo(-(a.x - pivot.x), 3);
        expect(b.y - pivot.y).toBeCloseTo(-(a.y - pivot.y), 3);
    });

    it('links only cubics', () => {
        const quad = points.map((p, i) =>
            i === 0
                ? { ...p, curve: { kind: 'quadratic', x: 2, y: 2 } as Curve }
                : p,
        );
        expect(
            linkedCurve(
                g,
                quad,
                false,
                { index: 1, kind: 'start' },
                right,
                false,
            ),
        ).toBeNull();
        expect(
            linkedCurve(
                g,
                points,
                false,
                { index: 1, kind: 'end' },
                right,
                false,
            ),
        ).toBeNull();
    });
});
