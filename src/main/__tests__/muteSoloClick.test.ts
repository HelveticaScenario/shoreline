import type { MixerClick } from '@modular/core';
import { expect, it, vi } from 'vitest';
import { createMuteSoloClick } from '../muteSoloClick';
import { playedRunsWithEngine } from './playedRunsFixture';

const PLAYING = { bass: true, lead: false };
const STOPPED = { bass: false, lead: true };

/** Clicks sent to an engine whose last stop ended update 1. */
function clicks() {
    const engine = playedRunsWithEngine();
    const setVideoMix = vi.fn();
    const video: MixerClick['video'] = [
        { mainOpacity: 1, strips: [], updateId: 1 },
    ];
    const click = createMuteSoloClick({
        playedRuns: engine.playedRuns,
        setVideoMix,
        synth: {
            setMixerMuteSolo: () => ({ gates: PLAYING, video }),
            setStoppedMuteSolo: (updateId) => (updateId === 1 ? STOPPED : null),
        },
    });
    return {
        ...engine,
        setVideoMix,
        solo: (sourceId: string | null, updateId?: number) =>
            click(sourceId, updateId, 'bass', undefined, true),
        video,
    };
}

it("answers with the playing patch's gates, and shows its pictures", () => {
    const { land, record, setVideoMix, solo, video } = clicks();
    record('song', 'bass: $saw(1)', 1);
    land(1);
    expect(solo('song', 1)).toBe(PLAYING);
    expect(setVideoMix.mock.calls).toEqual([[{ mixes: video }]]);
});

it('answers after a stop for the patch that played, and moves no picture', () => {
    const { clear, land, record, setVideoMix, solo } = clicks();
    record('song', 'bass: $saw(1)', 1);
    land(1);
    clear();
    expect(solo(null, 1)).toBe(STOPPED);
    expect(solo(null, 2)).toBeNull();
    expect(setVideoMix).not.toHaveBeenCalled();
});

it('answers nothing before a patch has played, nor for the first while it waits', () => {
    const { record, solo } = clicks();
    expect(solo(null)).toBeNull();
    record('song', 'bass: $saw(1)', 2);
    expect(solo('song', 2)).toBeNull();
});

it("answers nothing while another buffer's patch plays", () => {
    const { land, record, solo } = clicks();
    record('other', 'bass: $saw(1)', 3);
    land(3);
    expect(solo('song', 2)).toBeNull();
});
