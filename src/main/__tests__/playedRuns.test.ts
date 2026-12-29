import { afterEach, describe, expect, it, vi } from 'vitest';
import { playedRunsWithEngine, sliderText } from './playedRunsFixture';

const A = `${sliderText('cut', 1)}\nbass: $saw('c2')`;
const B = `${sliderText('cut', 1)}\nbass: $saw('e2')`;

function watched() {
    const fixture = playedRunsWithEngine();
    const heard: [string | undefined, boolean][] = [];
    fixture.playedRuns.watchPlayed((played, revised) =>
        heard.push([played?.source, revised]),
    );
    return { ...fixture, heard };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('PlayedRuns', () => {
    it('hears a run once it lands, not when it is recorded', () => {
        const { heard, land, playedRuns, record } = watched();
        record('song', A, 1);
        expect(heard).toEqual([]);
        land(1);
        playedRuns.check();
        playedRuns.check();
        expect(heard).toEqual([[A, false]]);
    });

    it('knows what plays however many runs replace each other before one lands', () => {
        const { heard, land, moveSlider, record } = watched();
        record('song', A, 1);
        land(1);
        for (let updateId = 2; updateId <= 40; updateId++) {
            record('song', B, updateId);
        }
        moveSlider('cut', 2);
        expect(heard).toEqual([
            [A, false],
            [A.replace("'cut', 1", "'cut', 2"), true],
        ]);
    });

    it('hears nothing for a cancelled run', () => {
        const { cancel, heard, land, playedRuns, record } = watched();
        record('song', A, 1);
        land(1);
        record('song', B, 2);
        cancel(2);
        playedRuns.check();
        expect(heard).toEqual([[A, false]]);
    });

    it.each([
        ['the same buffer', 'one'],
        ['another buffer', 'two'],
    ])('hears a run of %s playing the same source', (_case, sourceId) => {
        const { heard, land, playedRuns, record } = watched();
        record('one', A, 1);
        land(1);
        playedRuns.check();
        record(sourceId, A, 2);
        land(2);
        playedRuns.check();
        playedRuns.check();
        expect(heard).toHaveLength(2);
    });

    it('hears a run that landed before a control edit apart from the edit', () => {
        const { heard, land, moveSlider, record } = watched();
        record('song', A, 1);
        land(1);
        moveSlider('cut', 2);
        expect(heard).toEqual([
            [A, false],
            [A.replace("'cut', 1", "'cut', 2"), true],
        ]);
    });

    it('hears a run that landed before a stop, then the stop', () => {
        const { clear, heard, land, playedRuns, record } = watched();
        record('song', A, 1);
        land(1);
        clear();
        playedRuns.check();
        expect(heard).toEqual([
            [A, false],
            [undefined, false],
        ]);
    });

    it.each([
        ['for its bar', true],
        ['to play at once', false],
    ])(
        'looks for a landing every 250 ms while a run waits %s, and stops once none does',
        async (_case, held) => {
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
            const { heard, land, record } = watched();
            record('song', A, 1, held);
            await vi.advanceTimersByTimeAsync(250);
            expect(heard).toEqual([]);
            land(1);
            await vi.advanceTimersByTimeAsync(250);
            expect(heard).toEqual([[A, false]]);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it.each([1, 2, 3, 4])(
        'hears a run that lands as it is recorded, after %i looks at the engine',
        async (reads) => {
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
            const { heard, landAfter, record } = watched();
            landAfter(1, reads);
            record('song', A, 1);
            await vi.advanceTimersByTimeAsync(250);
            expect(heard).toEqual([[A, false]]);
            await vi.advanceTimersByTimeAsync(250);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it('sends control edits to the patch that plays, or is about to at once', () => {
        const { cancel, land, playedRuns, record } = watched();
        const taking = () =>
            ['one', 'two'].filter((song) => playedRuns.takesEdits(song));
        expect(taking()).toEqual([]);
        record('one', A, 1);
        expect(taking()).toEqual([]);
        land(1);
        record('two', A, 2);
        expect(taking()).toEqual(['one']);
        land(2);
        expect(taking()).toEqual(['two']);
        record('one', A, 3);
        cancel(3);
        expect(taking()).toEqual(['two']);
        record('one', A, 4, false);
        expect(taking()).toEqual(['one']);
    });

    it('holds a run for its bar only when it will change what plays', () => {
        const { land, playedRuns, record } = watched();
        record('one', A, 1);
        expect(playedRuns.waiting()?.updateId).toBe(1);
        land(1);
        expect(playedRuns.waiting()).toBeNull();
        record('one', A, 2);
        expect(playedRuns.waiting()).toBeNull();
        record('two', A, 3);
        expect(playedRuns.waiting()?.updateId).toBe(3);
        record('one', B, 4);
        expect(playedRuns.waiting()?.updateId).toBe(4);
    });
});
