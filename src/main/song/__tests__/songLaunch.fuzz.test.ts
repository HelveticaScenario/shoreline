import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { launchBar } from '../songLaunches';
import type { Launch } from '../songPlan';
import { SongTimeline } from '../songTimeline';
import { fuzzOptions } from './fuzzRuns';
import { LEAD, play, scenarioArb } from './songLaunchPlay';

describe('launches over the arrangement', () => {
    test('the engine plays what the model plays through holds and steps, on the grid, never closer than the lead', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const { cues, engine, final, models, problems } =
                    play(scenario);
                expect(problems).toEqual([]);
                const step = 1 / scenario.beatsPerBar;
                for (let beat = 0; beat * step <= final; beat++) {
                    const bar = beat * step + 1e-6;
                    const { model } = models.findLast(
                        ({ from }) => from <= bar,
                    )!;
                    expect([bar, engine.at(bar)]).toEqual([bar, model.at(bar)]);
                }
                // The arrangement's grid holds under every launch.
                let time = 0;
                for (const cue of cues) {
                    expect(cue.at).toBe(time);
                    time += cue.bars;
                }
            }),
            {
                ...fuzzOptions(300),
                examples: [
                    [
                        {
                            // A step moves where the launches `arrange()`
                            // made play, before a reload replays them.
                            beatsPerBar: 7,
                            controls: [{ at: 0, beat: true, kind: 'step' }],
                            cues: [
                                {
                                    beats: 1,
                                    queue: { beats: null, on: 'nextBeat' },
                                },
                            ],
                            end: 2,
                            extraTicks: [],
                            finishes: false,
                            jitter: [0],
                            presses: [],
                            reloadAt: 0.042857142857142864,
                        },
                    ],
                ],
            },
        );
    });
});

describe('a launch', () => {
    const arranged = (timeline: SongTimeline, lengths: number[]) => {
        let at = 0;
        for (const [index, bars] of lengths.entries()) {
            timeline.add({ at, bars, index, line: 1, ref: `c${index}` });
            at += bars;
        }
    };
    const launch = (
        at: number,
        bars: number | null,
        ref: string,
        grid = 1,
    ): Launch => ({
        at,
        bars,
        from: at - 0.5,
        grid,
        index: 50,
        line: 1,
        ref,
    });
    const starts = (timeline: SongTimeline, position: number) =>
        timeline
            .due(position)
            .map(({ covering, cue, start }) => [cue.ref, start, covering]);

    test('claims its bar and plays until the next cue', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [4, 4, 4]);
        expect(starts(timeline, -1)).toEqual([['c0', 0, false]]);
        timeline.launch(launch(4, null, 'pad'));
        expect(starts(timeline, 3.5)).toEqual([['pad', 4, false]]);
        expect(starts(timeline, 7)).toEqual([['c2', 8, false]]);
        expect(timeline.current(5)).toMatchObject({
            cue: { bars: null, ref: 'pad' },
            start: 4,
        });
    });

    test('with bars hides the cues under it, then the arrangement comes back', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [4, 1, 1, 4]);
        starts(timeline, -1);
        timeline.launch(launch(4, 3, 'fill'));
        expect(starts(timeline, 3.2)).toEqual([['fill', 4, false]]);
        expect(starts(timeline, 5.5)).toEqual([]);
        expect(starts(timeline, 6)).toEqual([['c3', 7, true]]);
        expect(timeline.current(7.5)).toMatchObject({
            cue: { at: 6, ref: 'c3' },
            launch: false,
            start: 7,
        });
    });

    test('before the cue that waits replaces it, which is submitted again after it', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [4, 4]);
        starts(timeline, -1);
        expect(starts(timeline, 3.05)).toEqual([['c1', 4, false]]);
        timeline.launch(launch(3.5, 0.25, 'hit'));
        expect(starts(timeline, 3.3)).toEqual([['hit', 3.5, false]]);
        expect(timeline.nextWake(3.3)).toBe(3.5);
        expect(starts(timeline, 3.5)).toEqual([['c0', 3.75, true]]);
        expect(starts(timeline, 3.75)).toEqual([['c1', 4, false]]);
    });

    test('that the playhead caught up with plays from the next bar', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8]);
        starts(timeline, -1);
        timeline.launch(launch(3.25, null, 'late'));
        expect(starts(timeline, 3.2)).toEqual([['late', 4, false]]);
    });

    test('shorter than the lead keeps the cue after it on its bar', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [16, 4]);
        starts(timeline, -1);
        expect(starts(timeline, 15)).toEqual([['c1', 16, false]]);
        const at = launchBar('nextBeat', 15.75, {
            beatsPerBar: 12,
            lead: LEAD,
            position: 15.75,
        });
        expect(at).toBeCloseTo(15 + 11 / 12, 9);
        timeline.launch(launch(at, null, 'fill', 12));
        expect(starts(timeline, 15.75)).toEqual([['fill', at, false]]);
        expect(starts(timeline, 15.92)).toEqual([['c1', 16, false]]);
    });

    test('behind a cue that waits moves to its next beat the lead reaches, leaving the launch made as it was', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [16, 4]);
        starts(timeline, -1);
        expect(starts(timeline, 15)).toEqual([['c1', 16, false]]);
        const made = launch(16.25, null, 'pad', 4);
        timeline.launch(made);
        expect(starts(timeline, 15.96)).toEqual([]);
        expect(starts(timeline, 16.17)).toEqual([['pad', 16.5, false]]);
        expect(made.at).toBe(16.25);
        expect(timeline.current(16.6)).toMatchObject({
            cue: { ref: 'pad' },
            start: 16.5,
        });
    });

    test('carries over a reload: the newest that started and every one to come', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [16]);
        starts(timeline, -1);
        const older = launch(2, null, 'older');
        const playing = launch(4, null, 'playing');
        const coming = launch(8, 2, 'coming');
        for (const made of [older, playing, coming]) {
            timeline.launch(made);
        }
        expect(timeline.launchesFrom(5)).toEqual([playing, coming]);
        const reloaded = new SongTimeline(true);
        arranged(reloaded, [16]);
        reloaded.carry(timeline.launchesFrom(5.5));
        expect(starts(reloaded, 5.5)).toEqual([['playing', 6, true]]);
        expect(starts(reloaded, 7.2)).toEqual([['coming', 8, false]]);
        expect(starts(reloaded, 9)).toEqual([['c0', 10, true]]);
    });
});
