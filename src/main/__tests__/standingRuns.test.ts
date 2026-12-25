import { describe, expect, it, vi } from 'vitest';
import type { TransportSnapshot } from '@modular/core';
import { createStandingRunsReader } from '../standingRuns';
import { SubmittedRuns } from '../submittedRuns';
import { submittedRun } from './submittedRun';

const FIRST = "bass: $saw('c2')\n";
const SECOND = "bass: $saw('e2')\n";
const BASS = { key: 'bass', mute: false, solo: false };

function reader({ applied = 0, cancelled = 0, stopped = false }) {
    const submittedRuns = new SubmittedRuns();
    const runs = [FIRST, SECOND].map((source, i) => {
        const run = submittedRun({ patch: { vuMeters: [BASS] } });
        submittedRuns.record('song', source, run, i + 1, true);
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
            isStopped: () => stopped,
            mixerFlags: () => ({ bass: { mute: false, solo: true } }),
            mixerGates: () => ({ bass: true }),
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
        expect(reader({ applied: 2, stopped: true }).read({})).toEqual([]);
    });

    it('carry the mutes and solos the engine plays them with', () => {
        const [{ result }] = reader({ applied: 2 }).read({});
        expect(result.appliedPatch?.vuMeters).toEqual([
            { ...BASS, solo: true },
        ]);
        expect(result.mixerGates).toEqual({ bass: true });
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
