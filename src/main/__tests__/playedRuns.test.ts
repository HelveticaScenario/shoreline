import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    assembleSnapshots,
    playedRunsWithEngine,
    sliderText,
    snapshotsOf,
} from './playedRunsFixture';

const A = snapshotsOf({ 'const:cut': sliderText('cut', 1), bass: 'b1' });
const B = snapshotsOf({ 'const:cut': sliderText('cut', 1), bass: 'b2' });

function watched() {
    const fixture = playedRunsWithEngine();
    const heard: [string | undefined, boolean][] = [];
    const stop = fixture.playedRuns.watchPlayed((played, revised) =>
        heard.push([played?.source, revised]),
    );
    return { ...fixture, heard, stop };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('PlayedRuns', () => {
    it('hears a run once it lands, not when it is recorded', () => {
        const { heard, land, playedRuns, submit } = watched();
        submit(1, A);
        expect(heard).toEqual([]);
        land(1);
        playedRuns.played();
        playedRuns.played();
        expect(heard).toEqual([[assembleSnapshots(A), false]]);
    });

    it('hears nothing for a cancelled run', () => {
        const { cancel, heard, land, playedRuns, submit } = watched();
        submit(1, A);
        land(1);
        submit(2, B);
        cancel(2);
        playedRuns.played();
        expect(heard).toEqual([[assembleSnapshots(A), false]]);
    });

    it.each([
        ['the same buffer', 'one'],
        ['another buffer', 'two'],
    ])('hears a run of %s playing the same source', (_case, sourceId) => {
        const { heard, land, playedRuns, submit } = watched();
        submit(1, A, 'one');
        land(1);
        playedRuns.played();
        submit(2, A, sourceId);
        land(2);
        playedRuns.played();
        playedRuns.played();
        expect(heard).toHaveLength(2);
    });

    it('hears a run that landed before a control edit apart from the edit', () => {
        const { heard, land, moveSlider, submit } = watched();
        submit(1, A);
        land(1);
        moveSlider('cut', 2);
        expect(heard).toEqual([
            [assembleSnapshots(A), false],
            [assembleSnapshots(A).replace("'cut', 1", "'cut', 2"), true],
        ]);
    });

    it('hears a run that landed before a stop, then the stop', () => {
        const { clear, heard, land, playedRuns, submit } = watched();
        submit(1, A);
        land(1);
        clear();
        expect(heard).toEqual([
            [assembleSnapshots(A), false],
            [undefined, false],
        ]);
        expect(playedRuns.played()).toBeNull();
    });

    it('looks for a landing every 250 ms while a run waits, and stops once none does', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const { heard, land, submit } = watched();
        submit(1, A);
        await vi.advanceTimersByTimeAsync(250);
        expect(heard).toEqual([]);
        land(1);
        await vi.advanceTimersByTimeAsync(250);
        expect(heard).toEqual([[assembleSnapshots(A), false]]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('calls nobody and keeps no timer once unsubscribed', () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const { heard, land, playedRuns, stop, submit } = watched();
        submit(1, A);
        stop();
        expect(vi.getTimerCount()).toBe(0);
        land(1);
        playedRuns.played();
        expect(heard).toEqual([]);
    });
});
