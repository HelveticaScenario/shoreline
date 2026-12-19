import { describe, expect, it } from 'vitest';
import type { AuditionReturnSource } from '../../../shared/auditionTypes';
import { assembleSnapshots } from '../../dsl/slotRegistry';
import {
    ledgerWithEngine,
    snapshotsOf,
} from '../../__tests__/updateLedgerFixture';
import { registryFor } from '../../committedSlots';
import { registerAuditionIpc } from '../auditionIpc';
import { AuditionReturns } from '../auditionReturns';

const MARK = { audition: { label: 'intro', nodeId: 'n1' } };
const BUFFER = snapshotsOf({ bass: 'b1', drums: 'd1' });
const NODE = snapshotsOf({ bass: 'n1', drums: 'd1' });

function setup() {
    const { engine, ledger } = ledgerWithEngine();
    const returns = new AuditionReturns(ledger);
    /** Submits a whole run of `snapshots` of buffer `song`, noting it first as the app does. */
    const run = (
        id: number,
        snapshots: typeof BUFFER,
        request: Partial<typeof MARK> = {},
        source = assembleSnapshots(snapshots),
    ) => {
        returns.noteSubmitted(id, request, {
            snapshots,
            source,
            sourceId: 'song',
        });
        ledger.record({
            commit: { route: 'whole', slots: [] },
            graph: { modules: [], scopes: [] } as never,
            snapshots,
            source,
            sourceId: 'song',
            updateId: id,
        });
    };
    let handler: (() => Promise<AuditionReturnSource | null>) | undefined;
    registerAuditionIpc((channel, registered) => {
        expect(channel).toBe('AUDITION_RETURN');
        handler = registered;
    }, returns);
    return {
        engine,
        ipc: () => handler!(),
        ledger: () => ledger,
        returns,
        run,
    };
}

describe('AuditionReturns', () => {
    it('holds an empty point for an audition while nothing plays', async () => {
        const { engine, ipc, returns, run } = setup();
        run(1, NODE, MARK);
        expect(returns.returnPoint()).toEqual({ point: null, since: 1 });
        engine.settle(1, 'applied');
        expect(returns.playingAudition() !== null).toBe(true);
        expect(returns.returnPoint()).toEqual({ point: null, since: 1 });
        expect(await ipc()).toBeNull();
    });

    it('never takes an audition that plays as the point, though it plays under the buffer’s id', async () => {
        const { engine, ipc, ledger, returns, run } = setup();
        run(1, NODE, MARK);
        engine.settle(1, 'applied');
        run(2, snapshotsOf({ bass: 'n2', drums: 'd2' }), MARK);
        engine.settle(2, 'applied');
        expect(returns.returnPoint()).toEqual({ point: null, since: 2 });
        expect(registryFor(ledger(), 'song', returns).snapshots.size).toBe(0);
        expect(await ipc()).toBeNull();
    });

    it('goes back to the point before a buffer run that was cancelled', async () => {
        const { engine, ipc, returns, run } = setup();
        const written = assembleSnapshots(BUFFER);
        run(1, BUFFER);
        engine.settle(1, 'applied');
        run(2, NODE, MARK);
        engine.settle(2, 'applied');
        run(3, snapshotsOf({ bass: 'edited', drums: 'd1' }));
        expect(await ipc()).toEqual({
            source: assembleSnapshots(
                snapshotsOf({ bass: 'edited', drums: 'd1' }),
            ),
            sourceId: 'song',
        });
        engine.settle(3, 'cancelled');
        expect(await ipc()).toEqual({ source: written, sourceId: 'song' });
        expect(returns.playingAudition()).toEqual(MARK.audition);
    });

    it('releases the point when its only audition is cancelled', () => {
        const { engine, returns, run } = setup();
        run(1, BUFFER);
        engine.settle(1, 'applied');
        run(2, NODE, MARK);
        expect(returns.returnPoint()?.point?.source).toBe(
            assembleSnapshots(BUFFER),
        );
        engine.settle(2, 'cancelled');
        expect(returns.returnPoint()).toBeNull();
        expect(returns.isAudition(2)).toBe(false);
    });

    it('returns to what the buffer played, its own text kept, over IPC', async () => {
        const { engine, ipc, returns, run } = setup();
        const written = `// verse\n${assembleSnapshots(BUFFER)}`;
        run(1, BUFFER, {}, written);
        engine.settle(1, 'applied');
        run(2, NODE, MARK);
        expect(returns.playingAudition() !== null).toBe(false);
        engine.settle(2, 'applied');
        expect(returns.playingAudition() !== null).toBe(true);
        expect(await ipc()).toEqual({ source: written, sourceId: 'song' });
    });

    it('keeps the first point through further auditions and ends with a buffer run landing', () => {
        const { engine, returns, run } = setup();
        run(1, BUFFER);
        engine.settle(1, 'applied');
        run(2, NODE, MARK);
        engine.settle(2, 'applied');
        run(3, snapshotsOf({ bass: 'n2' }), MARK);
        engine.settle(3, 'applied');
        expect(returns.returnPoint()?.point?.source).toBe(
            assembleSnapshots(BUFFER),
        );
        run(4, BUFFER);
        expect(returns.returnPoint()?.since).toBe(3);
        engine.settle(4, 'applied');
        expect(returns.returnPoint()).toBeNull();
        expect(returns.playingAudition() !== null).toBe(false);
    });

    it('releases the point when the engine stops', () => {
        const { engine, ledger, returns, run } = setup();
        run(1, BUFFER);
        engine.settle(1, 'applied');
        run(2, NODE, MARK);
        engine.settle(2, 'applied');
        ledger().clear();
        expect(returns.returnPoint()).toBeNull();
        expect(returns.playingAudition() !== null).toBe(false);
    });

    it('commits a live control into the point', () => {
        const { engine, returns, run } = setup();
        const slider = (value: number) =>
            `const cut = $slider('cut', ${value}, 100, 2000)`;
        const buffer = snapshotsOf({ 'const:cut': slider(500), bass: 'b1' });
        run(1, buffer);
        engine.settle(1, 'applied');
        run(2, NODE, MARK);
        returns.reviseControl(
            {
                bufferPath: 'song.sl',
                group: ['cut'],
                kind: 'slider',
                label: 'cut',
                value: 900,
            },
            {},
        );
        const point = returns.returnPoint()!.point!;
        expect(point.snapshots.get('const:cut')?.sourceText).toBe(slider(900));
        expect(point.source).toContain(slider(900));
        expect(point.snapshots.get('bass')?.sourceText).toBe('b1');
    });

    it('takes the latest buffer run waiting to play, not what plays', () => {
        const { engine, returns, run } = setup();
        run(1, BUFFER);
        engine.settle(1, 'applied');
        const next = snapshotsOf({ bass: 'b2', drums: 'd1' });
        run(2, next);
        run(3, NODE, MARK);
        expect(returns.returnPoint()?.point?.source).toBe(
            assembleSnapshots(next),
        );
    });
});
