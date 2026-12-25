import { describe, expect, it } from 'vitest';

import {
    HANDLE_ROOM,
    makeGeometry,
    positionToX,
    voltsToY,
    yToVolts,
} from './keyframesCanvas';
import { type Curve, curveValue, straightCubic } from './keyframesCurve';
import {
    type CurveHandle,
    curveForHandle,
    curveHandles,
    handleRadius,
    hitHandle,
    neighbourCurve,
} from './keyframesHandles';
import type { KeyframeView } from './keyframesModel';

const g = makeGeometry(440, 150);

function point(position: number, value: number, curve: Curve): KeyframeView {
    return {
        curve,
        curveLocked: false,
        curveWritten: true,
        driven: false,
        position,
        shared: true,
        timed: true,
        value,
    };
}

const END = point(1, 4, straightCubic(4, 0));

describe('curve handles', () => {
    it('puts a bend handle on the curve halfway along', () => {
        for (const bend of [0, 3, -5]) {
            const curve: Curve = { bend, kind: 'bend' };
            const [h] = curveHandles(g, [point(0, 0, curve), END], false);
            expect(h.kind).toBe('bend');
            expect(h.x).toBeCloseTo(positionToX(g, 0.5));
            expect(yToVolts(g, h.y)).toBeCloseTo(
                curveValue(curve, 0, 4, 0.5),
                4,
            );
        }
    });

    it("hangs a quadratic's control point from the middle of the line", () => {
        const [q] = curveHandles(
            g,
            [point(0, 0, { angle: 0, kind: 'quadratic', length: 5 }), END],
            false,
        );
        expect(q.kind).toBe('control');
        expect(q.x).toBeCloseTo(positionToX(g, 0.5));
        expect(yToVolts(g, q.y)).toBeCloseTo(2 + HANDLE_ROOM, 4);
        expect(q.anchors).toEqual([
            { x: positionToX(g, 0.5), y: voltsToY(g, 2) },
        ]);
    });

    it("hangs a cubic's handles from their keyframes", () => {
        const [start, end] = curveHandles(
            g,
            [
                point(0, 0, { a1: 5, a2: -5, kind: 'cubic', l1: 5, l2: 2.5 }),
                END,
            ],
            false,
        );
        expect([start.kind, end.kind]).toEqual(['start', 'end']);
        expect(yToVolts(g, start.y)).toBeCloseTo(HANDLE_ROOM, 4);
        expect(yToVolts(g, end.y)).toBeCloseTo(4 - HANDLE_ROOM / 2, 4);
        expect(start.anchors).toEqual([
            { x: positionToX(g, 0), y: voltsToY(g, 0) },
        ]);
    });

    it('shows a cable-driven handle but never grabs it', () => {
        const locked = point(0, 0, { bend: 1, kind: 'bend' });
        locked.curveLocked = true;
        const handles = curveHandles(g, [locked, END], false);
        expect(handles.map((h) => [h.kind, h.locked])).toEqual([
            ['bend', true],
        ]);
        const [h] = handles;
        expect(hitHandle(handles, h.x, h.y)).toBeNull();
    });

    it('drags each handle back to the curve it came from', () => {
        for (const curve of [
            { bend: 3, kind: 'bend' },
            { angle: -1, kind: 'quadratic', length: 3 },
            { a1: 1.5, a2: -3, kind: 'cubic', l1: 2, l2: 4 },
        ] as Curve[]) {
            const points = [point(0, 1, curve), END];
            for (const h of curveHandles(g, points, false)) {
                const back = curveForHandle(g, points, h, h.x, h.y);
                for (const [key, value] of Object.entries(curve)) {
                    const got = (back as Record<string, unknown>)[key];
                    if (typeof value === 'number') {
                        expect(got as number).toBeCloseTo(value, 3);
                    } else {
                        expect(got).toBe(value);
                    }
                }
            }
        }
    });

    it('caps a handle dragged past its reach', () => {
        const points = [point(0, 0, straightCubic(0, 4)), END];
        const curve = curveForHandle(
            g,
            points,
            { index: 0, kind: 'start', shift: 0 },
            positionToX(g, 0),
            voltsToY(g, 7.5),
        );
        expect(curve).toMatchObject({ l1: 5 });
        if (curve.kind === 'cubic') {
            expect(curve.a1).toBeCloseTo(5, 4);
        }
    });

    it('points a cubic handle dragged behind its keyframe straight up', () => {
        const points = [point(0.5, 0, straightCubic(0, 4)), END];
        const curve = curveForHandle(
            g,
            points,
            { index: 0, kind: 'start', shift: 0 },
            positionToX(g, 0.3),
            voltsToY(g, HANDLE_ROOM),
        );
        expect(curve).toMatchObject({ kind: 'cubic' });
        if (curve.kind === 'cubic') {
            expect(curve.a1).toBeCloseTo(5, 4);
            expect(curve.l1).toBeCloseTo(5, 4);
        }
    });

    it("keeps a quadratic's control point within its segment's time", () => {
        const points = [
            point(0, 0, { angle: 0, kind: 'quadratic', length: 0 }),
            END,
        ];
        const curve = curveForHandle(
            g,
            points,
            { index: 0, kind: 'control', shift: 0 },
            positionToX(g, 1.5),
            voltsToY(g, 2),
        );
        expect(curve).toMatchObject({ kind: 'quadratic' });
        if (curve.kind === 'quadratic') {
            expect(curve.angle).toBeCloseTo(2.5, 4);
            expect(curve.length).toBeCloseTo(2.5, 4);
        }
    });

    it('finds the nearest handle under the pointer', () => {
        const handles = curveHandles(
            g,
            [point(0, 0, straightCubic(0, 4)), END],
            false,
        );
        const [h] = handles;
        expect(hitHandle(handles, h.x + 3, h.y - 3)).toBe(h);
        expect(hitHandle(handles, h.x + 30, h.y + 30)).toBeNull();
    });

    it("draws the wrap segment's handles a loop earlier", () => {
        const points = [
            point(0.2, 0, straightCubic(0, 4)),
            point(0.6, 4, { a1: 0, a2: 0, kind: 'cubic', l1: 1, l2: 1 }),
        ];
        const width = g.right - g.left;
        const end = curveHandles(g, points, true).find(
            (h) => h.index === 1 && h.kind === 'end',
        )!;
        // The wrap segment runs 0.6 → 1.2; its end handle, a fifth of full
        // length flat, reaches a fifth back from the end: 1.08, drawn at 0.08.
        expect(end.shift).toBeCloseTo(width);
        expect(end.anchors[0].x).toBeCloseTo(positionToX(g, 0.2));
        expect(end.x).toBeCloseTo(positionToX(g, 0.08));
        const back = curveForHandle(g, points, end, end.x, end.y);
        expect(back).toMatchObject({ kind: 'cubic' });
        if (back.kind === 'cubic') {
            expect(back.l2).toBeCloseTo(1, 3);
            expect(back.a2).toBeCloseTo(0, 3);
        }
        expect(curveHandles(g, points, false).some((h) => h.index === 1)).toBe(
            false,
        );
    });

    it('brings a wrap handle that hangs from the last keyframe back on the left', () => {
        // The wrap segment runs 0.9 → 1.1; a flat start handle at full
        // length reaches its end at 1.1, drawn at 0.1.
        const points = [
            point(0.1, 0, straightCubic(0, 0)),
            point(0.9, 0, { a1: 0, a2: 0, kind: 'cubic', l1: 5, l2: 0 }),
        ];
        const start = curveHandles(g, points, true).find(
            (h) => h.index === 1 && h.kind === 'start',
        )!;
        expect(start.x).toBeCloseTo(positionToX(g, 0.1));
        const back = curveForHandle(g, points, start, start.x, start.y);
        expect(back).toMatchObject({ kind: 'cubic' });
        if (back.kind === 'cubic') {
            expect(back.l1).toBeCloseTo(5, 3);
        }
    });

    it('reaches across the segment flat, and HANDLE_ROOM volts up whatever its width', () => {
        expect([g.minVolts, g.maxVolts]).toEqual([
            -5 - HANDLE_ROOM,
            5 + HANDLE_ROOM,
        ]);
        for (const width of [0.5, 0.05]) {
            const flat: Curve = { a1: 0, a2: 5, kind: 'cubic', l1: 5, l2: 5 };
            const points = [point(0, 1, flat), point(width, 1, flat)];
            const [start, end] = curveHandles(g, points, false);
            expect(start.x).toBeCloseTo(positionToX(g, width));
            expect(end.x).toBeCloseTo(positionToX(g, width));
            expect(end.y).toBeCloseTo(voltsToY(g, 1) - handleRadius(g));
        }
    });
});

describe('neighbouring cubic handles', () => {
    const left: Curve = { a1: 0, a2: 1, kind: 'cubic', l1: 2, l2: 2 };
    const right: Curve = { a1: -1, a2: 0, kind: 'cubic', l1: 2, l2: 2 };
    const points = [
        point(0, 0, left),
        point(0.5, 4, right),
        point(1, 0, straightCubic(0, 0)),
    ];
    const pivot = { x: positionToX(g, 0.5), y: voltsToY(g, 4) };
    const at = (index: number, kind: 'start' | 'end', curve: Curve) =>
        curveHandles(
            g,
            points.map((p, i) => (i === index ? { ...p, curve } : p)),
            false,
        ).find((h) => h.index === index && h.kind === kind)!;
    const unit = (h: { x: number; y: number }) => {
        const len = Math.hypot(h.x - pivot.x, h.y - pivot.y);
        return { x: (h.x - pivot.x) / len, y: (h.y - pivot.y) / len };
    };

    it('turns the neighbour to point straight away, at its own length', () => {
        const moved: Curve = { ...right, a1: 2 } as Curve;
        const turned = neighbourCurve(
            g,
            points,
            false,
            { index: 1, kind: 'start' },
            moved,
            false,
        )!;
        expect(turned.index).toBe(0);
        const a = at(1, 'start', moved);
        const b = at(0, 'end', turned.curve);
        expect(unit(b).x).toBeCloseTo(-unit(a).x, 3);
        expect(unit(b).y).toBeCloseTo(-unit(a).y, 3);
        const before = at(0, 'end', left);
        expect(Math.hypot(b.x - pivot.x, b.y - pivot.y)).toBeCloseTo(
            Math.hypot(before.x - pivot.x, before.y - pivot.y),
            2,
        );
    });

    it('mirrors the length too', () => {
        const moved: Curve = { ...right, a1: -2, l1: 1.5 } as Curve;
        const turned = neighbourCurve(
            g,
            points,
            false,
            { index: 1, kind: 'start' },
            moved,
            true,
        )!;
        const a = at(1, 'start', moved);
        const b = at(0, 'end', turned.curve);
        expect(b.x - pivot.x).toBeCloseTo(-(a.x - pivot.x), 2);
        expect(b.y - pivot.y).toBeCloseTo(-(a.y - pivot.y), 2);
    });

    it('links only cubics', () => {
        const quad = points.map((p, i) =>
            i === 0
                ? {
                      ...p,
                      curve: {
                          angle: 0,
                          kind: 'quadratic',
                          length: 2,
                      } as Curve,
                  }
                : p,
        );
        expect(
            neighbourCurve(
                g,
                quad,
                false,
                { index: 1, kind: 'start' },
                right,
                false,
            ),
        ).toBeNull();
        expect(
            neighbourCurve(
                g,
                points,
                false,
                { index: 1, kind: 'start' },
                { bend: 1, kind: 'bend' },
                false,
            ),
        ).toBeNull();
    });

    it('links across the wrap', () => {
        // The wrap segment runs 0.8 → 1.2, into the first keyframe.
        const looped = [
            point(0.2, 0, left),
            point(0.5, 4, right),
            point(0.8, 0, { a1: 0, a2: 0, kind: 'cubic', l1: 2, l2: 2 }),
        ];
        const moved: Curve = { ...left, a1: 2 } as Curve;
        const turned = neighbourCurve(
            g,
            looped,
            true,
            { index: 0, kind: 'start' },
            moved,
            false,
        )!;
        expect(turned.index).toBe(2);
        const wrapped = looped.map((p, i) =>
            i === 0
                ? { ...p, curve: moved }
                : i === 2
                  ? { ...p, curve: turned.curve }
                  : p,
        );
        const handles = curveHandles(g, wrapped, true);
        const a = handles.find((h) => h.index === 0 && h.kind === 'start')!;
        const b = handles.find((h) => h.index === 2 && h.kind === 'end')!;
        const dir = (h: CurveHandle) => {
            const [o] = h.anchors;
            const len = Math.hypot(h.x - o.x, h.y - o.y);
            return { x: (h.x - o.x) / len, y: (h.y - o.y) / len };
        };
        expect(dir(b).x).toBeCloseTo(-dir(a).x, 3);
        expect(dir(b).y).toBeCloseTo(-dir(a).y, 3);
    });
});
