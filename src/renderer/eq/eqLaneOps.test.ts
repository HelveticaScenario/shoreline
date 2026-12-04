import { beforeEach, describe, expect, test } from 'vitest';

import { stubFrames } from '../app/__tests__/stubFrames';
import { eqOn } from './__tests__/eqHarness';
import { addLane, removeLane, selectLane } from './eqLaneOps';
import { addSection, changeSection } from './eqPanelOps';
import type { RawEqSection } from './eqPanelModel';

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

const peak = (gain: number): RawEqSection => ({
    freq: '1000hz',
    gain,
    type: 'peak',
});
const SHARED =
    "bass: $eq($saw('c2'), { sections: [{ type: 'peak', freq: '1000hz', gain: 3 }] })\n";
const TWO_LANES =
    "bass: $eq($saw('c2'), { sections: [[{ type: 'peak', freq: '1000hz', gain: 1 }], [{ type: 'peak', freq: '1000hz', gain: 3 }]] })\n";

describe('adding a lane', () => {
    test('splits the shared list into two copies and shows the new one', () => {
        const { ctx, panel, text } = eqOn(SHARED, { sections: [peak(3)] });
        addLane(ctx, panel);
        expect(text()).toBe(
            "bass: $eq($saw('c2'), { sections: [\n    [{ type: 'peak', freq: '1000hz', gain: 3 }],\n    [{ type: 'peak', freq: '1000hz', gain: 3 }],\n] })\n",
        );
        expect(panel.params.sections).toEqual([[peak(3)], [peak(3)]]);
        expect(panel.lane).toBe(1);
    });

    test('copies the code-only values of the list it copies', () => {
        const { ctx, panel } = eqOn(TWO_LANES, {
            sections: [[peak(1)], [peak(3)]],
        });
        panel.lane = 1;
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'commit', true);
        addLane(ctx, panel);
        expect(panel.lane).toBe(2);
        expect([...panel.ghosts]).toEqual([
            ['1:0', { gainDb: 6 }],
            ['2:0', { gainDb: 6 }],
        ]);
    });
});

describe('removing a lane', () => {
    test('down to one gives the shared list', () => {
        const { ctx, panel, text } = eqOn(TWO_LANES, {
            sections: [[peak(1)], [peak(3)]],
        });
        removeLane(ctx, panel, 0);
        expect(text()).toBe(SHARED);
        expect(panel.params.sections).toEqual([peak(3)]);
        expect(panel.lane).toBe(0);
    });

    test('below the one shown keeps showing it', () => {
        const { ctx, panel } = eqOn(TWO_LANES, {
            sections: [[peak(1)], [peak(3)]],
        });
        addLane(ctx, panel);
        panel.lane = 1;
        removeLane(ctx, panel, 0);
        expect(panel.lane).toBe(0);
        expect(panel.params.sections).toEqual([[peak(3)], [peak(1)]]);
    });
});

test('selecting another lane writes the change waiting for a frame first', () => {
    const { ctx, panel, text } = eqOn(TWO_LANES, {
        sections: [[peak(1)], [peak(3)]],
    });
    changeSection(ctx, panel, 0, { gainDb: 2 }, 'move', false);
    selectLane(ctx, panel, 1);
    expect(text()).toBe(TWO_LANES.replace('gain: 1', 'gain: 2'));
    expect(panel.lane).toBe(1);
    frames.next();
});

test('adding a section drops the changes logged for a queued run', () => {
    const { ctx, panel } = eqOn(SHARED, { sections: [peak(3)] });
    changeSection(ctx, panel, 0, { gainDb: 6 }, 'commit', false);
    expect(panel.changeLog.size).toBe(1);
    addSection(ctx, panel, 500, 0);
    expect(panel.changeLog.size).toBe(0);
});
