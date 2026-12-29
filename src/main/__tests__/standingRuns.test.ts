import { describe, expect, it, vi } from 'vitest';
import type { TransportSnapshot } from '@modular/core';
import {
    DEFAULT_LEVELS,
    videoMain,
    videoTrack,
} from '../../shared/video/__tests__/stripState';
import { createStandingRunsReader } from '../standingRuns';
import { SubmittedRuns } from '../submittedRuns';
import { submittedRun } from './submittedRun';

const FIRST = "bass: $saw('c2')\n";
const SECOND = "bass: $saw('e2')\n";
const BASS = { key: 'bass', mute: false, solo: false };
const BACK = videoTrack('back');
/** The levels of `BACK` once a fader moved in update `updateId`. */
const levelsIn = (updateId: number) => ({
    ...DEFAULT_LEVELS,
    opacity: updateId / 4,
});

function reader({ applied = 0, cancelled = 0, held = true }) {
    const submittedRuns = new SubmittedRuns();
    const runs = [FIRST, SECOND].map((source, i) => {
        const run = submittedRun({
            patch: { vuMeters: [BASS] },
            videoStrips: [BACK, videoMain(1)],
        });
        submittedRuns.record('song', source, run, i + 1, held);
        return run;
    });
    const updateRunRecords = vi.fn();
    const read = createStandingRunsReader({
        lspSupervisor: { updateRunRecords },
        submittedRuns,
        synth: {
            getTransportState: () =>
                ({
                    lastAppliedUpdateId: applied,
                    lastCancelledUpdateId: cancelled,
                }) as TransportSnapshot,
            mixerGates: (updateId) => ({
                back: updateId === 2,
                bass: updateId === 1,
            }),
            mixerSpec: (updateId) => ({
                strips: [
                    {
                        key: 'bass',
                        kind: 'track',
                        mute: updateId === 2,
                        muteModuleId: '__vuMute_bass',
                        solo: updateId === 1,
                    },
                ],
                video: {
                    mainOpacity: updateId / 8,
                    strips: [
                        {
                            ...BACK,
                            blend: updateId === 1 ? 'add' : 'normal',
                            isGroup: false,
                            levels: levelsIn(updateId),
                            mute: updateId === 1,
                            solo: updateId === 2,
                        },
                    ],
                },
            }),
        },
    });
    return { read, runs, submittedRuns, updateRunRecords };
}

const summary = (runs: ReturnType<ReturnType<typeof reader>['read']>) =>
    runs.map(({ result, source }) => [source, result.queued]);

describe('the runs a reloaded window shows', () => {
    it('are the playing one, then the one waiting for its bar', () => {
        expect(summary(reader({ applied: 1 }).read({}))).toEqual([
            [FIRST, false],
            [SECOND, true],
        ]);
        expect(summary(reader({ applied: 2 }).read({}))).toEqual([
            [SECOND, false],
        ]);
        expect(summary(reader({ applied: 1, cancelled: 2 }).read({}))).toEqual([
            [FIRST, false],
        ]);
    });

    it('include one the engine has yet to start, as it plays at once', () => {
        expect(summary(reader({ held: false }).read({}))).toEqual([
            [SECOND, false],
        ]);
        expect(summary(reader({ applied: 1, held: false }).read({}))).toEqual([
            [FIRST, false],
            [SECOND, false],
        ]);
    });

    it('are none once a stop clears them', () => {
        const { read, submittedRuns } = reader({ applied: 2 });
        submittedRuns.clear();
        expect(read({})).toEqual([]);
    });

    it('each carry what was clicked and moved in their mixers', () => {
        const [playing, waiting] = reader({ applied: 1 }).read({});
        expect(playing.result.appliedPatch?.vuMeters).toEqual([
            { ...BASS, solo: true },
        ]);
        expect(playing.result.videoStrips).toEqual([
            { ...BACK, blend: 'add', levels: levelsIn(1), mute: true },
            videoMain(0.125),
        ]);
        expect(playing.result.mixerGates).toEqual({ back: false, bass: true });
        expect(waiting.result.appliedPatch?.vuMeters).toEqual([
            { ...BASS, mute: true },
        ]);
        expect(waiting.result.videoStrips).toEqual([
            { ...BACK, levels: levelsIn(2), solo: true },
            videoMain(0.25),
        ]);
        expect(waiting.result.mixerGates).toEqual({ back: true, bass: false });
    });

    it('carry the control edits made since', () => {
        const { read, submittedRuns } = reader({ applied: 2 });
        submittedRuns.applyLiveControl(
            'song',
            {
                action: { prop: 'mute', type: 'state', value: true },
                bufferPath: 'song.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {},
            2,
            0,
        );
        expect(read({})[0].source).toBe("_bass: $saw('e2')\n");
    });

    it('are placed in the text of the editor showing their buffer alone', () => {
        const { read, runs, updateRunRecords } = reader({ applied: 2 });
        const editor = {
            source: '// intro\n' + SECOND,
            uri: 'file:///song.sl',
            version: 1,
        };
        read({ editor: { ...editor, sourceId: 'other' } });
        expect(runs[1].executed.remapForEditor).not.toHaveBeenCalled();
        read({ editor: { ...editor, sourceId: 'song' } });
        expect(runs[1].executed.remapForEditor).toHaveBeenCalledWith(
            editor.source,
        );
        expect(updateRunRecords).toHaveBeenCalledWith(
            expect.objectContaining({ uri: editor.uri, version: 1 }),
        );
    });
});
