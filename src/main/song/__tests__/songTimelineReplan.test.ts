import { readSongScript } from '@shoreline/lang';
import { describe, expect, test } from 'vitest';
import { Arrangement, type RunMessage } from '../songArrangement';
import { LaunchPlacer, type PlayheadReading } from '../songLaunches';
import { SongTimeline } from '../songTimeline';

const arranged = (timeline: SongTimeline, lengths: number[]) => {
    let at = 0;
    for (const [index, bars] of lengths.entries()) {
        timeline.add({ at, bars, index, line: index + 1, ref: `c${index}` });
        at += bars;
    }
};

const starts = (timeline: SongTimeline, position: number) =>
    timeline
        .due(position)
        .map(({ cue, replacing, start }) =>
            replacing ? [cue.ref, start, replacing.source] : [cue.ref, start],
        );

const reading = (position: number): PlayheadReading => ({
    beatsPerBar: 4,
    lead: 0.1,
    position,
});

/** Holds the arrangement from song bar `song`, pressed at `now`, and replans. */
const hold = (timeline: SongTimeline, now: number, song: number) => {
    const changed = timeline.plan.time.control(now + 0.1, {
        holds: 'before',
        rate: 0,
        song,
    });
    if (changed !== null) {
        timeline.replan(changed);
    }
    return changed;
};

describe('a timeline replanned from a bar', () => {
    test("held in a cue's last bar keeps the cue, submitted again as it was over the one that waits", () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8, 4]);
        const [first] = timeline.due(-1);
        timeline.composed(first.cue, 'intro as played');
        expect(starts(timeline, 7)).toEqual([['c1', 8]]);
        expect(hold(timeline, 7.5, 8)).toBe(8);
        expect(starts(timeline, 7.5)).toEqual([['c0', 8, 'intro as played']]);
        expect(timeline.current(12)).toMatchObject({
            cue: { ref: 'c0' },
            launch: false,
            start: 8,
        });
        expect(timeline.upcoming(12)).toBeNull();
        expect(timeline.nextWake(8)).toBeNull();
    });

    test('a cue whose source is not known yet is composed again', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8, 4]);
        timeline.due(-1);
        timeline.due(7);
        hold(timeline, 7.5, 8);
        expect(starts(timeline, 7.5)).toEqual([['c0', 8, null]]);
    });

    test('resumes the cue that starts where the hold froze at the resume', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8, 4, 4]);
        timeline.due(-1);
        timeline.due(7);
        hold(timeline, 7.5, 8);
        timeline.due(7.5);
        const changed = timeline.plan.time.control(10.3, { rate: 1, song: 11 });
        timeline.replan(changed!);
        expect(starts(timeline, 10.2)).toEqual([['c1', 11]]);
        expect(timeline.upcoming(10.2)).toMatchObject({
            cue: { ref: 'c1' },
            start: 11,
        });
        // The rest of the arrangement moves back by the bars held.
        expect(starts(timeline, 14)).toEqual([['c2', 15]]);
    });

    test('a step lands held on the next cue, which shows as upcoming', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8, 4, 4]);
        timeline.due(-1);
        const changed = timeline.plan.time.control(3.6, {
            arranged: 8,
            holds: 'at',
            rate: 0,
            song: 4,
        });
        timeline.replan(changed!);
        expect(timeline.upcoming(3.5)).toMatchObject({
            cue: { ref: 'c1' },
            start: 4,
        });
        expect(starts(timeline, 3.5)).toEqual([['c1', 4]]);
        expect(timeline.current(30)?.cue.ref).toBe('c1');
    });

    test('a hold taken back before its bar changes nothing', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8, 4]);
        timeline.due(-1);
        expect(hold(timeline, 6.4, 8)).toBe(8);
        expect(timeline.plan.time.control(6.6, { rate: 1, song: 8 })).toBe(8);
        timeline.replan(8);
        expect(timeline.plan.time.breakpoints).toHaveLength(1);
        expect(starts(timeline, 6.6)).toEqual([]);
        expect(starts(timeline, 7)).toEqual([['c1', 8]]);
    });

    test('what the plan still plays as decided is not submitted again', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8, 4, 4]);
        timeline.due(-1);
        expect(starts(timeline, 7)).toEqual([['c1', 8]]);
        timeline.replan(8);
        expect(starts(timeline, 7.2)).toEqual([]);
        hold(timeline, 9, 10);
        expect(starts(timeline, 9)).toEqual([]);
        expect(timeline.current(20)?.cue.ref).toBe('c1');
    });
});

describe('launches under a hold', () => {
    test("one `arrange()` made waits for the resume, a handler's plays at its press", () => {
        const timeline = new SongTimeline();
        const launches = new LaunchPlacer(timeline);
        arranged(timeline, [4, 4]);
        timeline.due(-1);
        hold(timeline, 2.5, 3);
        launches.add(
            {
                bars: 1,
                index: 9,
                line: 9,
                moment: 4,
                on: 'nextBar',
                ref: 'fill',
            },
            reading(2.6),
        );
        launches.add(
            {
                bars: null,
                index: 10,
                line: 10,
                on: 'nextBeat',
                pressed: 5.3,
                ref: 'pad',
            },
            reading(5.3),
        );
        expect(timeline.launchesFrom(-Infinity).map(({ ref }) => ref)).toEqual([
            'pad',
        ]);
        expect(starts(timeline, 5.3)).toEqual([['pad', 5.5]]);
        const changed = timeline.plan.time.control(7.2, { rate: 1, song: 8 });
        launches.retime(changed!, reading(7.1));
        // From bar 8 the arrangement moves on from bar 3: it reaches 4 at 9.
        expect(timeline.launchesFrom(-Infinity)).toMatchObject([
            { ref: 'pad' },
            { at: 9, from: 9, moment: 4, ref: 'fill' },
        ]);
        expect(starts(timeline, 7.1)).toEqual([['fill', 9]]);
        expect(starts(timeline, 9)).toEqual([['c1', 10]]);
    });

    test("a step moves where `arrange()`'s launches play", () => {
        const timeline = new SongTimeline();
        const launches = new LaunchPlacer(timeline);
        arranged(timeline, [8, 4]);
        timeline.due(-1);
        launches.add(
            {
                bars: 1,
                index: 9,
                line: 9,
                moment: 8,
                on: 'nextBar',
                ref: 'fill',
            },
            reading(5),
        );
        expect(timeline.launchesFrom(-Infinity)).toMatchObject([{ at: 8 }]);
        const changed = timeline.plan.time.control(5.2, {
            arranged: 8,
            holds: 'at',
            rate: 0,
            song: 6,
        });
        launches.retime(changed!, reading(5.1));
        expect(timeline.launchesFrom(-Infinity)).toMatchObject([
            { at: 6, ref: 'fill' },
        ]);
    });
});

describe('an arrangement', () => {
    const take = (run: Arrangement, msg: RunMessage, position = 0) =>
        new Promise<void>((resolve) =>
            run.take(msg, () => reading(position), resolve),
        );

    test('reports a cue from its arrangement bar and a launch from its song bar', async () => {
        const run = new Arrangement(
            1,
            readSongScript('export async function arrange() {}\n'),
            () => Promise.resolve(null),
        );
        await take(run, {
            at: 0,
            bars: 8,
            index: 0,
            line: 2,
            ref: 'intro',
            runId: 1,
            type: 'cue',
        });
        run.timeline.due(-1);
        run.time.control(2.6, { holds: 'before', rate: 0, song: 3 });
        run.timeline.replan(3);
        expect(run.cueAt(5)).toMatchObject({ at: 0, launch: false });
        await take(
            run,
            {
                from: 0,
                line: 3,
                on: 'nextBar',
                pressed: 5.5,
                ref: 'pad',
                runId: 1,
                type: 'launch',
            },
            5.5,
        );
        run.timeline.due(5.5);
        expect(run.cueAt(6.5)).toMatchObject({
            at: 6,
            label: 'pad',
            launch: true,
        });
    });

    test('tells its conductor where it stands, never moving back', () => {
        const run = new Arrangement(
            1,
            readSongScript('export async function arrange() {}\n'),
            () => Promise.resolve(null),
        );
        expect(run.playhead(1)).toBe(1);
        run.time.control(1.2, { holds: 'before', rate: 0, song: 2 });
        expect(run.playhead(1.5)).toBe(1.25);
        expect(run.playhead(9)).toBe(1.25);
        const carried = new Arrangement(
            2,
            readSongScript('export async function arrange() {}\n'),
            () => Promise.resolve(null),
            run,
        );
        expect(carried.playhead(9)).toBe(1.25);
        expect(carried.time).not.toBe(run.time);
        expect(carried.time.breakpoints).toEqual(run.time.breakpoints);
    });
});
