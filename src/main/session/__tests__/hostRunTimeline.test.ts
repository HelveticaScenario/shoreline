import { describe, expect, it } from 'vitest';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import { MAX_PENDING_PLAYBACK, RunTimeline } from '../hostRunTimeline';

/** 120 BPM in 4/4 from host time 0: 2 s a bar. */
const clock: SessionClockState = {
    denominator: 4,
    numerator: 4,
    originBar: 0,
    originHostMs: 0,
    playing: true,
    restartEpoch: 1,
    tempo: 120,
};

const BAR_MS = 2_000;

function run(seq: number, atBar?: number): SessionPlaybackCommand {
    return {
        atBar,
        bufferPath: 'song.sl',
        clock,
        kind: 'run',
        senderId: 'ana',
        seq,
        source: `kick: $saw(${seq})`,
        trigger: atBar === undefined ? 'Immediate' : 'NextBar',
    };
}

const seqs = (commands: readonly (SessionPlaybackCommand | null)[]) =>
    commands.map((command) => command?.seq);

describe('the run timeline', () => {
    it('keeps the last landed command and every one after it', () => {
        const timeline = new RunTimeline();
        timeline.record(run(1, 1), 0);
        timeline.record(run(2, 2), 0);
        timeline.record(run(3, 5), 0);
        const now = 3 * BAR_MS;
        const { lastPlayback, pendingPlayback } = timeline.joinState(
            clock,
            now,
        );
        expect(seqs([lastPlayback])).toEqual([2]);
        expect(seqs(pendingPlayback)).toEqual([3]);
    });

    it('sends a joiner the landed command first however many runs wait', () => {
        const timeline = new RunTimeline();
        timeline.record(run(1), 0);
        const waiting = MAX_PENDING_PLAYBACK + 6;
        for (let seq = 2; seq <= waiting + 1; seq += 1) {
            timeline.record(run(seq, 4), BAR_MS);
        }
        const { lastPlayback, pendingPlayback } = timeline.joinState(
            clock,
            BAR_MS,
        );
        expect(lastPlayback?.seq).toBe(1);
        expect(pendingPlayback).toHaveLength(MAX_PENDING_PLAYBACK);
        expect(pendingPlayback.at(-1)?.seq).toBe(waiting + 1);
    });

    it('gives a landed run its bar in the joining clock', () => {
        const timeline = new RunTimeline();
        timeline.record(run(1, 2), 0);
        const restarted = { ...clock, originBar: 0, originHostMs: BAR_MS };
        const { lastPlayback } = timeline.joinState(restarted, 5 * BAR_MS);
        expect(lastPlayback).toMatchObject({ atBar: 1, seq: 1 });
    });

    it('names the latest bar a run still waits for', () => {
        const timeline = new RunTimeline();
        timeline.record(run(1), 0);
        timeline.record(run(2, 6), 0);
        timeline.record(run(3, 4), 0);
        expect(timeline.latestUnlandedAtBar(BAR_MS)).toBe(6);
        expect(timeline.latestUnlandedAtBar(7 * BAR_MS)).toBeUndefined();
    });

    it('starts over at a stop or a transport restart', () => {
        const timeline = new RunTimeline();
        timeline.record(run(1, 4), 0);
        timeline.record(
            { clock, kind: 'stop', senderId: 'bo', seq: 2 },
            BAR_MS,
        );
        expect(seqs([timeline.joinState(clock, BAR_MS).lastPlayback])).toEqual([
            2,
        ]);
        timeline.record(run(3, 4), BAR_MS);
        timeline.record(
            { ...run(4), clock: { ...clock, restartEpoch: 2 } },
            BAR_MS,
        );
        const { lastPlayback, pendingPlayback } = timeline.joinState(
            clock,
            BAR_MS,
        );
        expect(lastPlayback?.seq).toBe(4);
        expect(pendingPlayback).toEqual([]);
    });

    it('drops the commands a revision removes', () => {
        const timeline = new RunTimeline();
        timeline.record(run(1), 0);
        timeline.record(run(2, 4), 0);
        timeline.revise((command) => (command.seq === 2 ? null : command));
        expect(timeline.latest()?.seq).toBe(1);
    });
});
