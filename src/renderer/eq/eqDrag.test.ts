import { beforeEach, describe, expect, test } from 'vitest';

import { checkLiteralDrag, DRAG_STEPS } from '../app/__tests__/dragChecks';
import {
    format,
    formatWithSpaceAt,
    settle,
} from '../app/__tests__/realTextModel';
import { stubFrames } from '../app/__tests__/stubFrames';
import { eqOn } from './__tests__/eqHarness';
import { addSection, changeSection, removeSection } from './eqPanelOps';

const CODE = `// a tone
bass: $eq($saw('c2'), { sections: [{ type: 'peak', freq: '1000hz', gain: 3 }] })
`;
const section = () => ({ freq: '1000hz', gain: 3, type: 'peak' as const });

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

describe('dragging a section', () => {
    test.each([false, true])(
        'moves only its frequency and gain (code only: %s)',
        (codeOnly) => {
            const { ctx, panel, ...document } = eqOn(CODE, {
                sections: [section()],
            });
            const move = (i: number, phase: 'commit' | 'move') =>
                changeSection(
                    ctx,
                    panel,
                    0,
                    { freqHz: 1100 + i * 10, gainDb: -i / 10 },
                    phase,
                    codeOnly,
                );
            checkLiteralDrag(
                document,
                (i) => {
                    move(i, 'move');
                    frames.next();
                },
                (i) =>
                    CODE.replace('1000hz', `${1100 + i * 10}hz`).replace(
                        'gain: 3',
                        `gain: ${-i / 10 || 0}`,
                    ),
                () => move(DRAG_STEPS - 1, 'commit'),
            );
            expect(format).not.toHaveBeenCalled();
        },
    );

    test('of one lane moves only that lane', () => {
        const source = CODE.replace(
            /\[\{.*\}\](?= \})/,
            "[[{ type: 'peak', freq: '1000hz', gain: 1 }], [{ type: 'peak', freq: '1000hz', gain: 3 }]]",
        );
        const { ctx, panel, ...document } = eqOn(source, {
            sections: [[{ ...section(), gain: 1 }], [section()]],
        } as never);
        panel.lane = 1;
        const move = (i: number, phase: 'commit' | 'move') =>
            changeSection(ctx, panel, 0, { gainDb: 4 + i / 10 }, phase, false);
        checkLiteralDrag(
            document,
            (i) => {
                move(i, 'move');
                frames.next();
            },
            (i) => source.replace('gain: 3', `gain: ${4 + i / 10}`),
            () => move(DRAG_STEPS - 1, 'commit'),
        );
    });

    test('writes a field the code leaves out, then formats', () => {
        const source = CODE.replace(', gain: 3', '');
        const { ctx, panel, text, undo } = eqOn(source, {
            sections: [{ freq: '1000hz', type: 'peak' }],
        });
        for (const gainDb of [1, 2, 3]) {
            changeSection(ctx, panel, 0, { gainDb }, 'move', false);
            frames.next();
        }
        expect(format).not.toHaveBeenCalled();
        changeSection(ctx, panel, 0, { gainDb: 3 }, 'commit', false);
        expect(text()).toBe(CODE);
        expect(format).toHaveBeenCalledTimes(1);
        undo();
        expect(text()).toBe(source);
    });

    test('leaves a field the code computes, beside one it writes', () => {
        const source = CODE.replace('gain: 3', 'gain: amount');
        const { ctx, panel, text } = eqOn(source, { sections: [section()] });
        for (let i = 1; i < 4; i++) {
            const change = { freqHz: 1000 + i, gainDb: i };
            changeSection(ctx, panel, 0, change, 'move', false);
            frames.next();
        }
        expect(text()).toBe(source.replace('1000hz', '1003hz'));
        expect(panel.notice).not.toBeNull();
    });
});

describe('adding and removing a section', () => {
    test('is one undo step, formatting included', async () => {
        formatWithSpaceAt(2);
        const { ctx, panel, text, undo } = eqOn(CODE, {
            sections: [section()],
        });
        addSection(ctx, panel, 500, 0);
        expect(panel.params.sections).toHaveLength(2);
        await settle();
        expect(text()).toContain('\n bass: ');
        const added = text();
        removeSection(ctx, panel, 1);
        undo();
        expect(text()).toBe(added);
        undo();
        expect(text()).toBe(CODE);
    });

    test('ends the drag under way', () => {
        const { ctx, panel, text, undo } = eqOn(CODE, {
            sections: [section()],
        });
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'move', false);
        addSection(ctx, panel, 500, 0);
        undo();
        expect(text()).toBe(CODE.replace('gain: 3', 'gain: 6'));
    });
});
