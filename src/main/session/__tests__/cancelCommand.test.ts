/**
 * What the host tells its peers when a waiting run is cancelled, and what the
 * runs still on their way play after other runs of the buffer land.
 */
import type { QueuedTrigger } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    SemanticControlIntent,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import type { ComingRun } from '../comingRun';
import { HostPlaybackController } from '../hostPlayback';
import { makeBridge } from './sessionPeerDocs';

const SONG = 'song.sl';
const cutAt = (value: number, note = 'c2') =>
    `bass: $saw('${note}').lpf($slider('cut', ${value}, 100, 5000))`;
const cutTo = (value: number): SemanticControlIntent => ({
    bufferPath: SONG,
    group: ['bass'],
    kind: 'slider',
    label: 'cut',
    value,
});

let sent: SessionPlaybackCommand[];
let own: SessionPlaybackCommand[];
let playback: HostPlaybackController;

const land = (run: ComingRun, trigger: QueuedTrigger = 'Immediate') =>
    playback.finalizeRun(run, trigger, 'ana');
const plays = (source: string, trigger?: QueuedTrigger) => {
    const run = playback.expectRun(SONG);
    run.plays(source);
    return land(run, trigger);
};

beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    sent = [];
    own = [];
    playback = new HostPlaybackController(
        makeBridge({ onPlaybackCommand: (command) => own.push(command) }),
        (command) => sent.push(command),
        vi.fn(),
    );
    plays(cutAt(800));
    vi.setSystemTime(1_005_000);
});
afterEach(() => vi.useRealTimers());

describe('a cancelled run', () => {
    it('names the run that plays on, as someone joining now would get it', () => {
        plays(cutAt(800, 'd2'), 'NextBar');
        expect(playback.cancelWaiting('ben')).toBe(true);
        const joined = playback.getJoinState().lastPlayback;
        expect(joined).toMatchObject({ seq: 1, source: cutAt(800) });
        expect(sent.at(-1)).toMatchObject({ kind: 'cancel', run: joined });
        expect(own.at(-1)).toMatchObject({ kind: 'cancel', run: null });
    });
});

describe('a control moved while a run is on its way', () => {
    it('gives way to the value another run that lands first has', () => {
        const slow = playback.expectRun(SONG);
        playback.applyLiveControl(SONG, cutTo(1200));
        plays(cutAt(3000));
        slow.plays(cutAt(3000, 'e2'));
        expect(land(slow)).toMatchObject({ source: cutAt(3000, 'e2') });
    });

    it('stays when the run that lands first has the value too', () => {
        const slow = playback.expectRun(SONG);
        playback.applyLiveControl(SONG, cutTo(1000));
        playback.applyLiveControl(SONG, cutTo(1200));
        plays(cutAt(1200));
        slow.plays(cutAt(800, 'e2'));
        expect(land(slow)).toMatchObject({ source: cutAt(1200, 'e2') });
    });

    it('is back once the runs that land first are cancelled', () => {
        const slow = playback.expectRun(SONG);
        playback.applyLiveControl(SONG, cutTo(1200));
        plays(cutAt(3000), 'NextBar');
        plays(cutAt(3000, 'd2'), 'NextBar');
        playback.cancelWaiting('ben');
        slow.plays(cutAt(800, 'e2'));
        expect(land(slow)).toMatchObject({ source: cutAt(1200, 'e2') });
    });
});
