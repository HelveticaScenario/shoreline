import type { TransportSnapshot } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { AuditionReturns } from '../../audition/auditionReturns';
import { assembleSnapshots } from '../../dsl/slotRegistry';
import { createPlayingPatchReader } from '../../playingPatch';
import {
    ledgerWithEngine,
    snapshotsOf,
} from '../../__tests__/updateLedgerFixture';
import { adoptedRun } from '../hostAdoptPlaying';
import { HostPlaybackController } from '../hostPlayback';
import { makeBridge } from './sessionPeerDocs';

const BUFFER = snapshotsOf({ bass: 'b1', drums: 'd1' });
const NODE = snapshotsOf({ bass: 'n1', pad: 'p1' });
const MARK = { label: 'intro', nodeId: 'n1' };
const WRITTEN = `// verse\n${assembleSnapshots(BUFFER)}`;

const transport = {
    cancelQueuedUpdate: () => {},
    getTransportState: () =>
        ({
            bar: 5,
            barPhase: 0,
            bpm: 120,
            isPlaying: true,
            lastAppliedUpdateId: 0,
            lastCancelledUpdateId: 0,
            timeSigDenominator: 4,
            timeSigNumerator: 4,
        }) as TransportSnapshot,
    isStopped: () => false,
};

/**
 * An engine that played the buffer, then `node` as an audition when given,
 * or queued it for the next bar when `queued`.
 */
function engineAfter(audition: boolean, sourceId = 'song', queued = false) {
    const { engine, ledger } = ledgerWithEngine();
    const returns = new AuditionReturns(ledger);
    const run = (
        id: number,
        snapshots: typeof BUFFER,
        source: string,
        mark?: typeof MARK,
        runSourceId = 'song',
        lands = true,
    ) => {
        const asRun = { snapshots, source, sourceId: runSourceId };
        returns.noteSubmitted(id, { audition: mark }, asRun);
        ledger.record({
            ...asRun,
            commit: { route: 'whole', slots: [] },
            graph: { modules: [], scopes: [] } as never,
            updateId: id,
        });
        if (lands) {
            engine.settle(id, 'applied');
        }
    };
    run(1, BUFFER, WRITTEN, undefined, sourceId);
    if (audition) {
        run(2, NODE, assembleSnapshots(NODE), MARK, 'song', !queued);
    }
    const read = createPlayingPatchReader(
        {
            ...transport,
            cancelQueuedUpdate: () => engine.settle(2, 'cancelled'),
        },
        ledger,
        returns,
    );
    return Object.assign(read, { returns });
}

function host(read: ReturnType<typeof createPlayingPatchReader>) {
    const adopted = adoptedRun(
        { path: 'song.sl', sourceId: 'song' },
        read(),
        'host',
    );
    expect(adopted).not.toBeNull();
    const playback = new HostPlaybackController(makeBridge(), () => {});
    playback.adopt(adopted!);
    return playback;
}

describe('hosting while auditioning', () => {
    it('adopts the return point as the baseline and the audition as what plays', () => {
        const playback = host(engineAfter(true));
        expect(playback.getLastPlayback()).toMatchObject({
            atBar: 5,
            audition: MARK,
            source: assembleSnapshots(NODE),
        });
        expect(playback.returnSource('song.sl')).toBe(WRITTEN);
        expect(playback.getCommittedSlotSources('song.sl')).toEqual(
            new Map([
                ['bass', 'b1'],
                ['drums', 'd1'],
            ]),
        );
    });

    it('adopts what plays as the baseline when no audition holds a point', () => {
        const playback = host(engineAfter(false));
        expect(playback.getLastPlayback()).not.toHaveProperty('audition');
        expect(playback.returnSource('song.sl')).toBe(WRITTEN);
    });

    it('cancels an audition still waiting for its bar, so every peer starts from the buffer', () => {
        const read = engineAfter(true, 'song', true);
        const playback = host(read);
        expect(playback.getLastPlayback()).not.toHaveProperty('audition');
        expect(playback.getLastPlayback()).toMatchObject({ source: WRITTEN });
        expect(read.returns.returnPoint()).toBeNull();
        expect(read.returns.playingAudition()).toBeNull();
    });

    it("keeps no baseline when the point is another buffer's", () => {
        const playback = host(engineAfter(true, 'other'));
        expect(playback.getLastPlayback()).toMatchObject({ audition: MARK });
        expect(playback.returnSource('song.sl')).toBeNull();
    });
});
