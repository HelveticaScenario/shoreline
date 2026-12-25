import { beforeEach, describe, expect, it } from 'vitest';

import { contextOver, panelOn } from '../inlinePanel/__tests__/panelHarness';
import { stubFrames } from '../app/__tests__/stubFrames';
import { keyframesPanel as makePanel } from './__tests__/keyframesHarness';
import { straightCubic } from './keyframesCurve';
import { type RawKeyframesParams, viewLane } from './keyframesModel';
import {
    addKeyframe,
    drawStroke,
    moveKeyframe,
    removeKeyframe,
    setCurve,
} from './keyframesPanelOps';
import type { KeyframesPanel } from './keyframesPanelRuntime';

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

describe('keyframe panel ops', () => {
    it('moves a value without giving an even keyframe a position', () => {
        const { ctx, sent } = contextOver<KeyframesPanel>(null);
        const panel = makePanel({ keyframes: [[0], [3], [1]] });
        moveKeyframe(ctx, panel, 1, { value: 4.12345 }, 'commit');
        frames.next();
        expect(sent).toEqual([
            [{ op: 'set', path: ['keyframes', 1], value: [4.123, null] }],
        ]);
    });

    it('keeps a dragged position between its neighbours', () => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const panel = makePanel({
            keyframes: [
                [0, 0],
                [3, 0.5],
                [1, 0.75],
            ],
        });
        moveKeyframe(ctx, panel, 1, { position: 0.9 }, 'move');
        expect(panel.params.keyframes[1]).toEqual([3, 0.75]);
    });

    it('moves one lane of a per-lane value', () => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const panel = makePanel({ keyframes: [[[0, 2]], [1]] });
        panel.lane = 1;
        moveKeyframe(ctx, panel, 0, { value: 3 }, 'move');
        expect(panel.params.keyframes[0]).toEqual([[0, 3], null]);
    });

    it('adds bare between evenly spaced keyframes', () => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const even = makePanel({ keyframes: [[0], [4]] });
        addKeyframe(ctx, even, 0.5, 2);
        expect(even.params.keyframes).toEqual([[0], [2, null], [4]]);
        expect(even.selected).toBe(1);
    });

    it('adds at its position between timed keyframes', () => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const timed = makePanel({
            keyframes: [
                [0, 0],
                [4, 1],
            ],
        });
        addKeyframe(ctx, timed, 0.25, 2);
        expect(timed.params.keyframes).toEqual([
            [0, 0],
            [2, 0.25],
            [4, 1],
        ]);
    });

    it.each([
        [{ angle: 4, kind: 'quadratic', length: 1 }, [0, null, [1, 4]]],
        [{ bend: 1.234, kind: 'bend' }, [0, null, 1.23]],
        [{ bend: 0, kind: 'bend' }, [0, null]],
    ] as const)('sets a segment curve of %j', (curve, keyframe) => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const panel = makePanel({ keyframes: [[0, null, 2], [4]] });
        setCurve(ctx, panel, 0, curve, 'commit');
        expect(panel.params.keyframes[0]).toEqual(keyframe);
    });

    it('never removes the last keyframe', () => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const panel = makePanel({ keyframes: [[0], [4]] });
        removeKeyframe(ctx, panel, 1);
        removeKeyframe(ctx, panel, 0);
        expect(panel.params.keyframes).toEqual([[0]]);
    });
});

describe('curves as each lane plays them', () => {
    const lfo = { module: 'lfo', port: 'output', type: 'cable' };
    const params: RawKeyframesParams = {
        keyframes: [
            [0, null, 2],
            [1, null, [[1, -3]]],
            [2, null, [lfo, 4]],
            [3, null, [1, 2, lfo, 4]],
            4,
        ],
    };
    const live = {
        curves: [
            [
                [2, 0],
                [-3, 0],
                [1.5, 4, 0, 0],
                [1, 2, 3.5, 4],
                [0, 0, 0, 0],
            ],
        ],
        playhead: [0],
        value: [0],
        values: [[0, 1, 2, 3, 4]],
    };
    const curves = (lane: number, indices: number[]) =>
        indices.map((i) => {
            const { curve, curveLocked } = viewLane(params, lane, live)[i];
            return [curve, curveLocked];
        });

    it('reads a curve written in the code, per lane where it is one', () => {
        expect(curves(1, [0, 1, 4])).toEqual([
            [{ bend: 2, kind: 'bend' }, false],
            [{ bend: -3, kind: 'bend' }, true],
            [straightCubic(4, 0), false],
        ]);
    });

    it('reads a curve a cable drives from what it plays, locked', () => {
        expect(curves(0, [2, 3])).toEqual([
            [{ angle: 4, kind: 'quadratic', length: 1.5 }, true],
            [{ a1: 2, a2: 4, kind: 'cubic', l1: 1, l2: 3.5 }, true],
        ]);
        expect(curves(1, [2, 3])).toEqual([
            [{ angle: 4, kind: 'quadratic', length: 0 }, true],
            [{ a1: 2, a2: 4, kind: 'cubic', l1: 1, l2: 0 }, true],
        ]);
    });
});

describe('pen strokes', () => {
    it('paints steps over the cells it crosses, keeping the rest', () => {
        const { ctx } = contextOver<KeyframesPanel>(null);
        const panel = makePanel({
            keyframes: [
                [1, 0],
                [1, 1],
            ],
        });
        panel.grid = 4;
        drawStroke(ctx, panel, 0.3, 4, 'move');
        drawStroke(ctx, panel, 0.6, 2, 'move');
        drawStroke(ctx, panel, 0.6, 2, 'commit');
        // The line at 1 keeps its shape up to and from the stroke's edges.
        expect(panel.params.keyframes).toEqual([
            [1, 0],
            [1, 0.25],
            [4, 0.25],
            [4, 0.5],
            [2, 0.5],
            [2, 0.75],
            [1, 0.75],
            [1, 1],
        ]);
        expect(panel.stroke).toBeNull();
    });

    it('writes a stroke into the code as one undo step', () => {
        const source = `$keyframes([[1, 0, 2], [1, 1]])`;
        const { ctx, text, undo } = panelOn<KeyframesPanel>(
            source,
            '$keyframes',
        );
        const panel = makePanel({
            keyframes: [
                [1, 0, [2]],
                [1, 1],
            ],
        });
        panel.def = {
            ...panel.def,
            sourceLocation: { column: 1, line: 1, offset: 0 },
        };
        panel.grid = 2;
        drawStroke(ctx, panel, 0.6, 3, 'move');
        drawStroke(ctx, panel, 0.6, 3, 'commit');
        // The kept keyframe keeps its curve.
        expect(text()).toBe(
            `$keyframes([[1, 0, 2], [1, 0.5], [3, 0.5], [3, 1]])`,
        );
        undo();
        expect(text()).toBe(source);
    });
});
