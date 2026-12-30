import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionClockState } from '../../../shared/sessionTypes';
import { barAtHostMs, hostMsAtBar } from '../clockSync';
import { HostPlaybackController } from '../hostPlayback';
import { makeBridge } from './sessionPeerDocs';

const SONG = 'song.sl';
const OTHER = 'other.sl';
const at = (bpm: number, note = 'c2') =>
    `$setTempo(${bpm})\nbass: $saw('${note}')\n`;
const START = 1_005_100;

let playback: HostPlaybackController;
let clocks: SessionClockState[];

const plays = (
    bufferPath: string,
    source: string,
    tempo: number,
    trigger: 'Immediate' | 'NextBar',
) => {
    const run = playback.expectRun(bufferPath);
    run.plays(source);
    run.transport = { denominator: 4, numerator: 4, tempo };
    return playback.finalizeRun(run, trigger, 'ana');
};
const tap = (bufferPath: string, value: number) =>
    playback.applyLiveControl(bufferPath, { bufferPath, kind: 'tempo', value });
const bar = () => barAtHostMs(playback.getClock(), Date.now());

beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    clocks = [];
    playback = new HostPlaybackController(makeBridge(), vi.fn(), (clock) =>
        clocks.push(clock),
    );
    plays(SONG, at(120), 120, 'Immediate');
    vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

describe('a tempo tapped while an update waits for its bar', () => {
    it('stays when the update is cancelled', () => {
        plays(SONG, at(120, 'd2'), 120, 'NextBar');
        tap(SONG, 90);
        const before = bar();
        expect(playback.cancelWaiting('ben')).toBe(true);
        expect(playback.getClock().tempo).toBe(90);
        expect(bar()).toBeCloseTo(before);
        expect(playback.playingSource(SONG)).toBe(at(90));
    });

    it('moves when the update lands', () => {
        const run = plays(SONG, at(120, 'd2'), 120, 'NextBar');
        tap(SONG, 60);
        const landsMs = hostMsAtBar(
            playback.getClock(),
            Number(run.kind === 'run' && run.atBar),
        );
        vi.setSystemTime(landsMs - 300);
        expect(playback.cancellable).not.toBeNull();
        vi.setSystemTime(landsMs - 100);
        expect(playback.cancellable).toBeNull();
    });

    it('waits with a patch that replaces another', () => {
        plays(OTHER, at(100), 100, 'NextBar');
        const before = bar();
        tap(OTHER, 90);
        expect(clocks.at(-1)).toMatchObject({ nextTempo: 90, tempo: 120 });
        expect(playback.cancelWaiting('ben')).toBe(true);
        expect(playback.getClock().tempo).toBe(120);
        expect(bar()).toBeCloseTo(before);
    });
});
