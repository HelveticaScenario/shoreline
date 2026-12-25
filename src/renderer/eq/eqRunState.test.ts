import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import '../app/__tests__/realTextModel';
import { stubFrames } from '../app/__tests__/stubFrames';
import {
    beginSlotRun,
    clearSlotRunState,
    getSlotRunState,
    recordSlotRun,
} from '../app/slotRunState';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../session/sessionBridge';
import { eqOn } from './__tests__/eqHarness';
import { changeSection } from './eqPanelOps';

const BUFFER = '/workspace/song.sl';
const CODE = `bass: $eq($saw('c2'), { sections: [{ type: 'peak', freq: '1000hz', gain: 3 }] })`;

const commitLiveControl = vi.fn(async () => {});
const solo = getSessionBridgeState().snapshot;

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    vi.useFakeTimers();
    frames = stubFrames();
    commitLiveControl.mockClear();
    vi.stubGlobal('window', {
        electronAPI: {
            session: {
                commitControl: async () => ({ applied: true }),
                sendLiveControl: async () => {},
                setControlLock: async () => {},
            },
            synthesizer: { commitLiveControl },
        },
    });
    clearSlotRunState();
    recordSlotRun(beginSlotRun(BUFFER), {
        diff: {
            addedSlots: ['track:bass'],
            removedSlots: [],
            unchangedSlots: [],
            updatedSlots: [],
        },
        source: CODE,
    });
});

afterEach(() => {
    setSessionSnapshot(solo);
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

/** Drag the section's gain through `steps` steps, then release it. */
function drag(steps: number, codeOnly: boolean): void {
    const { ctx, panel } = eqOn(
        CODE,
        { sections: [{ freq: '1000hz', gain: 3, type: 'peak' }] },
        `file://${BUFFER}.mts`,
    );
    for (let i = 1; i <= steps; i++) {
        changeSection(ctx, panel, 0, { gainDb: -i / 10 }, 'move', codeOnly);
        frames.next();
        vi.advanceTimersByTime(16);
    }
    changeSection(ctx, panel, 0, { gainDb: -steps / 10 }, 'commit', codeOnly);
}

const played = () => getSlotRunState().committedSources.get('track:bass');

describe('an EQ drag in what plays', () => {
    test.each([false, true])(
        'reads as applied only when the engine plays it (in a session: %s)',
        (inSession) => {
            if (inSession) {
                setSessionSnapshot({
                    ...solo,
                    role: 'host',
                    selfId: 'peer-1',
                    status: 'connected',
                    workspaceRoot: '/workspace',
                });
            }
            drag(3, true);
            expect(played()).toBe(CODE);
            drag(3, false);
            expect(played()).toBe(CODE.replace('gain: 3', 'gain: -0.3'));
        },
    );

    test('reaches Main once, however many steps it takes', () => {
        drag(30, false);
        vi.runAllTimers();
        expect(commitLiveControl).toHaveBeenCalledTimes(1);
    });
});
