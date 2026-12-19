import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyLiveControl } from '../committedSlots';
import type { PlayedSubmission } from '../updateLedger';
import { ledgerWithEngine, snapshotsOf, submit } from './updateLedgerFixture';

const BASE = { bass: 'b1', drums: 'd1' };

function watched() {
    const fixture = ledgerWithEngine();
    const heard: (Pick<PlayedSubmission, 'source' | 'updateId'> | null)[] = [];
    fixture.ledger.watchPlayed((played) =>
        heard.push(
            played && { source: played.source, updateId: played.updateId },
        ),
    );
    return { ...fixture, heard };
}

describe('UpdateLedger.watchPlayed', () => {
    it('hears a run once it lands, not when it is recorded', () => {
        const { engine, heard, ledger } = watched();
        submit(ledger, 1, snapshotsOf(BASE), 'all');
        expect(ledger.hasPending()).toBe(true);
        expect(heard).toEqual([]);

        engine.settle(1, 'applied');
        ledger.played();
        expect(heard).toEqual([{ source: 'b1\n;\nd1', updateId: 1 }]);
        expect(ledger.hasPending()).toBe(false);

        ledger.played();
        expect(heard).toHaveLength(1);
    });

    it('hears each slot as it fires, naming the newest run it takes from', () => {
        const { engine, heard, ledger } = watched();
        submit(ledger, 1, snapshotsOf(BASE), 'all');
        engine.settle(1, 'applied');
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2' }), ['bass']);
        submit(ledger, 3, snapshotsOf({ bass: 'b2', drums: 'd2' }), ['drums']);
        engine.settle(3, 'applied', ['drums']);
        ledger.played();
        engine.settle(2, 'applied', ['bass']);
        ledger.played();

        expect(heard).toEqual([
            { source: 'b1\n;\nd1', updateId: 1 },
            { source: 'b1\n;\nd2', updateId: 3 },
            { source: 'b2\n;\nd2', updateId: 3 },
        ]);
    });

    it('hears nothing for a cancelled run or one playing the same source', () => {
        const { engine, heard, ledger } = watched();
        submit(ledger, 1, snapshotsOf(BASE), 'all');
        engine.settle(1, 'applied');
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2' }), 'all');
        engine.settle(2, 'cancelled');
        submit(ledger, 3, snapshotsOf(BASE), 'all');
        engine.settle(3, 'applied');
        ledger.played();
        expect(heard).toEqual([{ source: 'b1\n;\nd1', updateId: 1 }]);
    });

    it('hears a control edit revise what plays', () => {
        const { engine, heard, ledger } = watched();
        const slider = (value: number) =>
            `const cut = $slider('cut', ${value}, 100, 2000)`;
        submit(
            ledger,
            1,
            snapshotsOf({ 'const:cut': slider(500), bass: 'b1' }),
            'all',
        );
        engine.settle(1, 'applied');
        ledger.played();
        applyLiveControl(
            ledger,
            { isAudition: () => false },
            {
                bufferPath: 'song.sl',
                group: ['cut'],
                kind: 'slider',
                label: 'cut',
                value: 900,
            },
            {},
        );
        expect(heard).toHaveLength(2);
        expect(heard[1]!.source).toContain(slider(900));
        expect(heard[1]!.updateId).toBe(1);
    });

    it('settles before clearing, so a run that landed before a stop is heard', () => {
        const { engine, heard, ledger } = watched();
        submit(ledger, 1, snapshotsOf(BASE), 'all');
        engine.settle(1, 'applied');
        ledger.clear();
        expect(heard).toEqual([{ source: 'b1\n;\nd1', updateId: 1 }, null]);
        expect(ledger.played()).toBeNull();
    });

    it('stops calling once unsubscribed', () => {
        const { engine, heard, ledger } = watched();
        const calls: unknown[] = [];
        const stop = ledger.watchPlayed((played) => calls.push(played));
        stop();
        submit(ledger, 1, snapshotsOf(BASE), 'all');
        engine.settle(1, 'applied');
        ledger.played();
        expect(calls).toEqual([]);
        expect(heard).toHaveLength(1);
    });

    it('hears a run that landed before a control edit apart from the edit', () => {
        const { engine, ledger } = ledgerWithEngine();
        const heard: [string | undefined, boolean][] = [];
        ledger.watchPlayed((played, revised) =>
            heard.push([played?.source, revised]),
        );
        submit(ledger, 1, snapshotsOf(BASE), 'all');
        engine.settle(1, 'applied');
        ledger.revise(({ snapshots }) => ({ snapshots, source: 'edited' }));
        expect(heard).toEqual([
            ['b1\n;\nd1', false],
            ['edited', true],
        ]);
    });

    describe('with no other reader', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('settles every 250 ms while a run waits, and stops once none does', async () => {
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
            const { engine, heard, ledger } = watched();
            submit(ledger, 1, snapshotsOf(BASE), 'all');
            engine.settle(1, 'applied');
            expect(heard).toEqual([]);
            await vi.advanceTimersByTimeAsync(250);
            expect(heard).toEqual([{ source: 'b1\n;\nd1', updateId: 1 }]);
            expect(vi.getTimerCount()).toBe(0);
        });
    });
});
