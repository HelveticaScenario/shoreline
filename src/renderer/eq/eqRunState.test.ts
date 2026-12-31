import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { withControlPlaying } from '../../shared/playingControls';
import type { LiveControlAnchor } from '../../shared/playingControls';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import '../app/__tests__/realTextModel';
import { stubFrames } from '../app/__tests__/stubFrames';
import {
    beginSlotRun,
    clearSlotRunState,
    playingSource,
    recordSlotRun,
} from '../app/slotRunState';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../session/sessionBridge';
import { eqOn } from './__tests__/eqHarness';
import { changeSection, removeSection } from './eqPanelOps';

const BUFFER = '/workspace/song.sl';
const CODE = `bass: $eq($saw('c2'), { sections: [{ type: 'peak', freq: '1000hz', gain: 3 }] })`;

const commitLiveControl = vi.fn(
    async (
        _sourceId: string | null,
        _intent: SemanticControlIntent,
        _madeAt: number,
        _liveAnchor?: LiveControlAnchor,
    ) => {},
);
const solo = getSessionBridgeState().snapshot;

/** Plays `source`, run from the buffer the tests edit. */
const play = (source: string) =>
    recordSlotRun(beginSlotRun({ bufferId: BUFFER, source, sourceId: 'song' }));

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    vi.useFakeTimers();
    frames = stubFrames();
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
    play(CODE);
    commitLiveControl.mockClear();
});

afterEach(() => {
    setSessionSnapshot(solo);
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

/**
 * Drag the gain of the first EQ's section in `code` through `steps` steps, then
 * release it. Returns the code after.
 */
function drag(steps: number, codeOnly: boolean, code = CODE): string {
    const { ctx, model, panel } = eqOn(
        code,
        { sections: [{ freq: '1000hz', gain: 3, type: 'peak' }] },
        `file://${BUFFER}.mts`,
    );
    for (let i = 1; i <= steps; i++) {
        changeSection(ctx, panel, 0, { gainDb: -i / 10 }, 'move', codeOnly);
        frames.next();
        vi.advanceTimersByTime(16);
    }
    changeSection(ctx, panel, 0, { gainDb: -steps / 10 }, 'commit', codeOnly);
    return model.getValue();
}

const played = playingSource;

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

    test('reaches Main as one move with all that its steps set', () => {
        const { ctx, model, panel } = eqOn(
            CODE,
            { sections: [{ freq: '1000hz', gain: 3, type: 'peak' }] },
            `file://${BUFFER}.mts`,
        );
        const step = (change: Parameters<typeof changeSection>[3]) => {
            changeSection(ctx, panel, 0, change, 'move', false);
            frames.next();
            vi.advanceTimersByTime(16);
        };
        step({ freqHz: 500, gainDb: 1 });
        step({ gainDb: 2 });
        step({ freqHz: 700 });
        vi.runAllTimers();

        expect(played()).toBe(model.getValue());
        expect(played()).toContain("freq: '700hz', gain: 2");
        expect(commitLiveControl).toHaveBeenCalledTimes(1);
        const [, intent, , liveAnchor] = commitLiveControl.mock.calls[0];
        expect(withControlPlaying(CODE, intent, { liveAnchor })).toBe(played());
    });

    test('stays in its own section when one before it goes right after', () => {
        const two = CODE.replace(
            'gain: 3 }',
            "gain: 3 }, { type: 'peak', freq: '2000hz', gain: 1 }, { type: 'peak', freq: '3000hz', gain: 2 }",
        );
        play(two);
        commitLiveControl.mockClear();
        const { ctx, model, panel } = eqOn(
            two,
            {
                sections: [
                    { freq: '1000hz', gain: 3, type: 'peak' },
                    { freq: '2000hz', gain: 1, type: 'peak' },
                    { freq: '3000hz', gain: 2, type: 'peak' },
                ],
            },
            `file://${BUFFER}.mts`,
        );
        changeSection(ctx, panel, 1, { gainDb: -4 }, 'commit', false);
        removeSection(ctx, panel, 0);
        changeSection(ctx, panel, 1, { gainDb: -5 }, 'commit', false);
        vi.runAllTimers();

        expect(played()).toBe(model.getValue());
        expect(
            commitLiveControl.mock.calls.reduce(
                (text, [, intent, , liveAnchor]) =>
                    withControlPlaying(text, intent, { liveAnchor }) ?? text,
                two,
            ),
        ).toBe(model.getValue());
    });

    describe('whose neighbors were deleted', () => {
        const eq = (note: string, gain: number) =>
            `$eq($saw('${note}'), { sections: [{ type: 'peak', freq: '1000hz', gain: ${gain} }] })`;
        const mix = (...eqs: string[]) => `m: $mix([${eqs.join(', ')}])`;
        const [a, b, c] = [eq('c2', 1), eq('e2', 2), eq('g2', 3)];
        const moved = eq('g2', -0.5);

        /** What Main makes of `playing` by the moves it was told of. */
        const inMain = (playing: string) =>
            commitLiveControl.mock.calls.reduce(
                (text, [, intent, , liveAnchor]) =>
                    withControlPlaying(text, intent, { liveAnchor }) ?? text,
                playing,
            );

        test('stays out of one whose place its own took', () => {
            const playing = mix(a, b, c);
            play(playing);

            const live = drag(5, false, mix(c, b));
            vi.runAllTimers();
            drag(5, false, live);
            vi.runAllTimers();

            expect(played()).toBe(playing);
            expect(inMain(playing)).toBe(playing);
        });

        test('is found again once its neighbor is back', () => {
            const bufferId = '/workspace/twins.sl';
            const playing = mix(c, c);
            recordSlotRun(
                beginSlotRun({ bufferId, source: playing, sourceId: 'twins' }),
            );
            const song = eqOn(
                playing,
                { sections: [{ freq: '1000hz', gain: 3, type: 'peak' }] },
                `file://${bufferId}.mts`,
            );
            const move = (gainDb: number) => {
                changeSection(
                    song.ctx,
                    song.panel,
                    0,
                    { gainDb },
                    'move',
                    false,
                );
                frames.next();
                changeSection(
                    song.ctx,
                    song.panel,
                    0,
                    { gainDb },
                    'commit',
                    false,
                );
                vi.runAllTimers();
            };
            const twin = `, ${c}`;
            const at = playing.lastIndexOf(twin);
            song.type(at, '', at + twin.length);
            move(-0.3);
            expect(played()).toBe(playing);

            song.type(song.text().lastIndexOf('])'), twin);
            move(-0.5);
            expect(song.text()).toBe(mix(moved, c));
            expect(played()).toBe(song.text());
            expect(inMain(playing)).toBe(song.text());
        });

        test.each([
            ['alone', [a, b, c], [c], [a, b, moved]],
            ['before a new one', [a, c], [c, eq('b2', 4)], [a, moved]],
        ])(
            'reaches its own call in Main when it is left %s',
            (_case, playing, live, after) => {
                play(mix(...playing));
                drag(5, false, mix(...live));
                vi.runAllTimers();

                expect(played()).toBe(mix(...after));
                expect(commitLiveControl).toHaveBeenCalledTimes(1);
                expect(inMain(mix(...playing))).toBe(mix(...after));
            },
        );
    });
});
