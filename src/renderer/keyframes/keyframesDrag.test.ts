import { beforeEach, describe, expect, test } from 'vitest';

import { checkLiteralDrag, DRAG_STEPS } from '../app/__tests__/dragChecks';
import {
    format,
    formatWithSpaceAt,
    settle,
} from '../app/__tests__/realTextModel';
import { stubFrames } from '../app/__tests__/stubFrames';
import { keyframesOn } from './__tests__/keyframesHarness';
import type { Curve } from './keyframesCurve';
import { addKeyframe, moveKeyframe, setCurve } from './keyframesPanelOps';

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

const hundredths = (value: number) => Number(value.toFixed(2));

describe('dragging a keyframe', () => {
    test('moves only its value and position', () => {
        const { ctx, holding, panel, ...document } = keyframesOn(
            '[[0, 0], [3, 0.5], [1, 1]]',
            [
                [0, 0],
                [3, 0.5],
                [1, 1],
            ],
        );
        const at = (i: number) => ({ position: 0.3 + i / 100, value: -i / 20 });
        checkLiteralDrag(
            document,
            (i) => {
                moveKeyframe(ctx, panel, 1, at(i), 'move');
                frames.next();
            },
            (i) =>
                holding(
                    `[[0, 0], [${hundredths(-i / 20) || 0}, ${hundredths(0.3 + i / 100)}], [1, 1]]`,
                ),
            () => moveKeyframe(ctx, panel, 1, at(DRAG_STEPS - 1), 'commit'),
        );
        expect(format).not.toHaveBeenCalled();
    });

    test.each([
        ['[0, 3, 1]', (v: number) => `[0, ${v}, 1]`, [0, 3, 1], 0],
        [
            '[0, [[2, 3], 0.5], 1]',
            (v: number) => `[0, [[2, ${v}], 0.5], 1]`,
            [0, [[2, 3], 0.5], 1],
            1,
        ],
    ] as const)('%s moves only its value', (list, to, keyframes, lane) => {
        const { ctx, holding, panel, ...document } = keyframesOn(
            list,
            structuredClone(keyframes) as never,
        );
        panel.lane = lane;
        checkLiteralDrag(
            document,
            (i) => {
                moveKeyframe(ctx, panel, 1, { value: 4 + i / 100 }, 'move');
                frames.next();
            },
            (i) => holding(to(hundredths(4 + i / 100))),
            () =>
                moveKeyframe(
                    ctx,
                    panel,
                    1,
                    { value: 4 + (DRAG_STEPS - 1) / 100 },
                    'commit',
                ),
        );
    });

    test.each([
        [
            '[[0, 0, 2], [1, 1]]',
            (i: number): Curve => ({ bend: 1 + i / 100, kind: 'bend' }),
            (i: number) => `[[0, 0, ${hundredths(1 + i / 100)}], [1, 1]]`,
        ],
        [
            '[[0, 0, [1, 4]], [1, 1]]',
            (i: number): Curve => ({
                angle: -1 - i / 100,
                kind: 'quadratic',
                length: 1 + i / 100,
            }),
            (i: number) =>
                `[[0, 0, [${hundredths(1 + i / 100)}, ${hundredths(-1 - i / 100)}]], [1, 1]]`,
        ],
        [
            '[[0, 0, [1, 2, 3, 4]], [1, 1]]',
            (i: number): Curve => ({
                a1: 2,
                a2: 3 + i / 100,
                kind: 'cubic',
                l1: 1,
                l2: 4,
            }),
            (i: number) => {
                const a2 = hundredths(3 + i / 100);
                return `[[0, 0, [1, 2, 4, ${a2}]], [1, 1]]`;
            },
        ],
    ])('%s moves only its curve', (list, curveAt, code) => {
        const { ctx, holding, panel, ...document } = keyframesOn(list, [
            [0, 0, 2],
            [1, 1],
        ]);
        checkLiteralDrag(
            document,
            (i) => {
                setCurve(ctx, panel, 0, curveAt(i), 'move');
                frames.next();
            },
            (i) => holding(code(i)),
            () => setCurve(ctx, panel, 0, curveAt(DRAG_STEPS - 1), 'commit'),
        );
        expect(format).not.toHaveBeenCalled();
    });
});

describe('a curve dragged straight', () => {
    test('stays a literal until the release takes it out', () => {
        const { ctx, holding, panel, source, text, undo } = keyframesOn(
            '[[0, 0, 2], [1, 1]]',
            [
                [0, 0, 2],
                [1, 1],
            ],
        );
        const straight: Curve = { bend: 0, kind: 'bend' };
        setCurve(ctx, panel, 0, { bend: 1, kind: 'bend' }, 'move');
        frames.next();
        setCurve(ctx, panel, 0, straight, 'move');
        frames.next();
        expect(text()).toBe(holding('[[0, 0, 0], [1, 1]]'));
        setCurve(ctx, panel, 0, straight, 'commit');
        expect(text()).toBe(holding('[[0, 0], [1, 1]]'));
        expect(format).toHaveBeenCalledTimes(1);
        undo();
        expect(text()).toBe(source);
    });

    test('that the code leaves out stays out', () => {
        const { ctx, panel, source, text } = keyframesOn('[0, 1]', [0, 1]);
        setCurve(ctx, panel, 0, { bend: 0, kind: 'bend' }, 'commit');
        expect(text()).toBe(source);
    });

    test('and bent again is written in its new form', () => {
        const { ctx, holding, panel, source, text, undo } = keyframesOn(
            '[0, 1]',
            [0, 1],
        );
        for (const length of [1, 2]) {
            const curve = { angle: 4, kind: 'quadratic', length } as const;
            setCurve(ctx, panel, 0, curve, 'move');
            frames.next();
        }
        setCurve(
            ctx,
            panel,
            0,
            { angle: 4, kind: 'quadratic', length: 2 },
            'commit',
        );
        expect(text()).toBe(holding('[[0, null, [2, 4]], 1]'));
        undo();
        expect(text()).toBe(source);
    });
});

describe('a curve dragged into another form', () => {
    test('from a quadratic curve to a bend is written as a bend', () => {
        const { ctx, holding, panel, text } = keyframesOn(
            '[[0, 0, [1, 4]], [1, 1]]',
            [
                [0, 0, [1, 4]],
                [1, 1],
            ],
        );
        const quadratic = { angle: 4, kind: 'quadratic', length: 2 } as const;
        setCurve(ctx, panel, 0, quadratic, 'move');
        frames.next();
        setCurve(ctx, panel, 0, { bend: 3, kind: 'bend' }, 'move');
        frames.next();
        expect(text()).toBe(holding('[[0, 0, 3], [1, 1]]'));
    });
});

test('adding a keyframe is one undo step, formatting included', async () => {
    formatWithSpaceAt(2);
    const { ctx, holding, panel, source, text, undo } = keyframesOn(
        '[0, 1]',
        [0, 1],
    );
    addKeyframe(ctx, panel, 0.5, 2);
    expect(text()).toBe(holding('[0, 2, 1]'));
    await settle();
    expect(text()).toBe(holding('[0, 2, 1]').replace('env', ' env'));
    undo();
    expect(text()).toBe(source);
});
