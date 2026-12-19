import type { UpdateOutcome, UpdateStatus } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { PendingRuns, type RunningBuffer } from '../pendingRuns';

const buffer = (name: string): RunningBuffer => ({
    bufferId: `${name}.sl`,
    sourceId: name,
});

function run(updateId: number, sentSlots: string[] | null, name = 'song') {
    return { payload: updateId, running: buffer(name), sentSlots, updateId };
}

const outcome = (
    updateId: number,
    status: UpdateStatus,
    firedSlots: string[] = [],
): UpdateOutcome => ({ firedSlots, status, updateId });

/** The settlements of `outcomes`, by kind and run. */
function settle(runs: PendingRuns<number>, ...outcomes: UpdateOutcome[]) {
    return runs.settle(outcomes).map((s) => {
        switch (s.kind) {
            case 'show':
                return [s.kind, s.run.updateId, [...s.heldSlots].sort()];
            case 'late':
                return [s.kind, s.run.updateId, s.firedSlots];
            case 'cancel':
                return [s.kind, s.run.updateId, s.running?.sourceId ?? null];
        }
    });
}

describe('pending runs', () => {
    it('settle each on its own outcome, whatever order they land in', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, ['track:bass']));
        runs.add(run(2, ['track:drums']));
        expect(
            settle(runs, outcome(1, 'pending'), outcome(2, 'pending')),
        ).toEqual([]);
        expect(
            settle(
                runs,
                outcome(1, 'pending'),
                outcome(2, 'applied', ['track:drums']),
            ),
        ).toEqual([['show', 2, ['track:bass']]]);
        expect(runs.ids()).toEqual([1]);
        expect(settle(runs, outcome(1, 'applied', ['track:bass']))).toEqual([
            ['late', 1, ['track:bass']],
        ]);
        expect(runs.size).toBe(0);
    });

    it('landing together show the newest, holding nothing back', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, ['track:bass']));
        runs.add(run(2, ['track:drums']));
        expect(
            settle(
                runs,
                outcome(2, 'applied', ['track:drums']),
                outcome(1, 'applied', ['track:bass']),
            ),
        ).toEqual([
            ['show', 1, []],
            ['show', 2, []],
        ]);
    });

    it('hold back a sent slot that never fired', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, ['track:bass', 'track:drums']));
        expect(settle(runs, outcome(1, 'applied', ['track:bass']))).toEqual([
            ['show', 1, ['track:drums']],
        ]);
    });

    it('hold back nothing for a whole run', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, null));
        expect(settle(runs, outcome(1, 'applied'))).toEqual([['show', 1, []]]);
    });

    it('cancelled hand the running marker to the newest run left', () => {
        const runs = new PendingRuns<number>();
        expect([...runs.showNow(1, buffer('a'))]).toEqual([]);
        runs.add(run(2, ['track:bass'], 'b'));
        runs.add(run(3, ['track:bass'], 'c'));
        expect(settle(runs, outcome(3, 'cancelled'))).toEqual([
            ['cancel', 3, 'b'],
        ]);
        expect(settle(runs, outcome(2, 'cancelled'))).toEqual([
            ['cancel', 2, 'a'],
        ]);
    });

    it('cancelled under a newer run leave the marker with it', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(2, ['track:bass'], 'b'));
        runs.add(run(3, ['track:drums'], 'c'));
        expect(settle(runs, outcome(2, 'cancelled'))).toEqual([
            ['cancel', 2, null],
        ]);
    });

    it('shown at once hold back the slots older runs still wait to fire', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, ['track:bass']));
        expect([...runs.showNow(2, buffer('song'))]).toEqual(['track:bass']);
        expect(settle(runs, outcome(1, 'applied', ['track:bass']))).toEqual([
            ['late', 1, ['track:bass']],
        ]);
    });

    it('never hold back a slot the shown run took over from an older one', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, ['track:bass', 'track:drums']));
        runs.add(run(2, ['track:bass']));
        expect(
            settle(
                runs,
                outcome(1, 'pending'),
                outcome(2, 'applied', ['track:bass']),
            ),
        ).toEqual([['show', 2, ['track:drums']]]);
        expect(settle(runs, outcome(1, 'applied', ['track:drums']))).toEqual([
            ['late', 1, ['track:drums']],
        ]);
    });

    it('shown at once never hold back the slots they send', () => {
        const runs = new PendingRuns<number>();
        runs.add(run(1, ['track:bass', 'track:drums']));
        expect([...runs.showNow(2, buffer('song'), ['track:bass'])]).toEqual([
            'track:drums',
        ]);
    });

    it('cleared forget everything', () => {
        const runs = new PendingRuns<number>();
        runs.showNow(5, buffer('a'));
        runs.add(run(6, null));
        expect(runs.clear().map((r) => r.updateId)).toEqual([6]);
        runs.add(run(1, null));
        expect(settle(runs, outcome(1, 'applied'))).toEqual([['show', 1, []]]);
    });
});
