import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { CodeStyle } from '../dsl/listEdits';
import { STRAIGHT } from './keyframesMath';
import { type RawKeyframesParams, viewLane } from './keyframesModel';
import {
    addKeyframe,
    drawStroke,
    moveKeyframe,
    removeKeyframe,
    setCurve,
} from './keyframesPanelOps';
import type {
    KeyframesPanel,
    KeyframesPanelContext,
} from './keyframesPanelRuntime';

function makePanel(params: RawKeyframesParams): KeyframesPanel {
    return {
        callbacks: {} as KeyframesPanel['callbacks'],
        codeTimer: null,
        def: { key: 'keyframes:k', moduleId: 'k' },
        engineFrame: null,
        grid: 16,
        index: 0,
        lane: 0,
        lastCodeWrite: 0,
        lastEditSeq: 0,
        live: null,
        notice: null,
        params,
        pen: { mode: 'step', on: false },
        pendingCode: new Map(),
        selected: null,
        stroke: null,
        zone: null,
    };
}

/** A live-only context: no model, so only the engine params change. */
function makeCtx() {
    let seq = 0;
    const sent: RawKeyframesParams[] = [];
    const ctx: KeyframesPanelContext = {
        codeStyle: { quote: "'" } as CodeStyle,
        editor: null,
        nextEditSeq: () => ++seq,
        render: vi.fn(),
        setModuleParam: (_id, _type, params) => {
            sent.push(structuredClone(params) as RawKeyframesParams);
            return Promise.resolve();
        },
        setup: null,
    };
    return { ctx, sent };
}

beforeAll(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
        queueMicrotask(cb);
        return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
});

describe('keyframe panel ops', () => {
    it('moves a value without giving an even keyframe a position', async () => {
        const { ctx, sent } = makeCtx();
        const panel = makePanel({ keyframes: [[0], [3], [1]] });
        moveKeyframe(ctx, panel, 1, { value: 4.12345 }, 'commit');
        await Promise.resolve();
        expect(sent.at(-1)!.keyframes[1]).toEqual([4.123, null]);
    });

    it('keeps a dragged position between its neighbours', () => {
        const { ctx } = makeCtx();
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
        const { ctx } = makeCtx();
        const panel = makePanel({ keyframes: [[[0, 2]], [1]] });
        panel.lane = 1;
        moveKeyframe(ctx, panel, 0, { value: 3 }, 'move');
        expect(panel.params.keyframes[0]).toEqual([[0, 3], null]);
    });

    it('adds in position order, bare in an evenly spaced list', () => {
        const { ctx } = makeCtx();
        const even = makePanel({ keyframes: [[0], [4]] });
        addKeyframe(ctx, even, 0.5, 2);
        expect(even.params.keyframes).toEqual([[0], [2, null], [4]]);
        expect(even.selected).toBe(1);
        const timed = makePanel({
            keyframes: [
                [0, 0],
                [4, 1],
            ],
        });
        addKeyframe(ctx, timed, 0.25, 2);
        expect(timed.params.keyframes[1]).toEqual([2, 0.25]);
    });

    it('sets a segment curve and never removes the last keyframe', () => {
        const { ctx } = makeCtx();
        const panel = makePanel({ keyframes: [[0], [4]] });
        setCurve(ctx, panel, 0, { kind: 'quadratic', x: 1, y: 4 }, 'commit');
        expect(panel.params.keyframes[0]).toEqual([0, null, [1, 4]]);
        setCurve(ctx, panel, 0, { bend: 1.234, kind: 'bend' }, 'commit');
        expect(panel.params.keyframes[0]).toEqual([0, null, 1.23]);
        setCurve(ctx, panel, 0, { bend: 0, kind: 'bend' }, 'commit');
        expect(panel.params.keyframes[0]).toEqual([0, null]);
        removeKeyframe(ctx, panel, 1);
        removeKeyframe(ctx, panel, 0);
        expect(panel.params.keyframes).toHaveLength(1);
    });
});

describe('curves as each lane plays them', () => {
    it('reads every curve form, and live controls for cables', () => {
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
        const lane1 = viewLane(params, 1, live);
        expect(lane1.map((k) => [k.curve, k.curveLocked])).toEqual([
            [{ bend: 2, kind: 'bend' }, false],
            [{ bend: -3, kind: 'bend' }, true],
            [{ kind: 'quadratic', x: 0, y: 4 }, true],
            [{ kind: 'cubic', x1: 1, x2: 0, y1: 2, y2: 4 }, true],
            [STRAIGHT, false],
        ]);
        expect(viewLane(params, 0, live)[2].curve).toEqual({
            kind: 'quadratic',
            x: 1.5,
            y: 4,
        });
        expect(viewLane(params, 0, live)[3].curve).toEqual({
            kind: 'cubic',
            x1: 1,
            x2: 3.5,
            y1: 2,
            y2: 4,
        });
    });
});

describe('pen strokes', () => {
    it('paints steps over the cells it crosses, keeping the rest', () => {
        const { ctx } = makeCtx();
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

    it('ramps from the centre in ramp-up mode', () => {
        const { ctx } = makeCtx();
        const panel = makePanel({ keyframes: [0, 0] });
        panel.grid = 2;
        panel.pen = { mode: 'rampUp', on: true };
        drawStroke(ctx, panel, 0.1, -3, 'move');
        drawStroke(ctx, panel, 0.1, -3, 'commit');
        // Nothing lies before the stroke, so the keyframe at 0 goes; the
        // one at 1 lies beyond it, so the curve keeps its value at 0.5.
        expect(panel.params.keyframes).toEqual([
            [0, 0],
            [-3, 0.5],
            [0, 0.5],
            [0, 1],
        ]);
    });
});
