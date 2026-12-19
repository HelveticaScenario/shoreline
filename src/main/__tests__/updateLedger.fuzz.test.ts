import type { UpdateStatus } from '@modular/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { assembleSnapshots } from '../dsl/slotRegistry';
import {
    ledgerWithEngine,
    snapshotsOf,
    submit,
    textsOf,
} from './updateLedgerFixture';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 3000);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const SLOTS = ['bass', 'drums', 'lead', 'pad'];

/** A run as the model keeps it: never folded, settled in place. */
interface ModelRun {
    whole: boolean;
    sourceId: string;
    texts: Record<string, string>;
    changed: Set<string>;
    sent: Set<string>;
    status: UpdateStatus;
    fired: Set<string>;
}

type Op =
    | { kind: 'whole'; slots: boolean[]; other: boolean }
    | { kind: 'slots'; change: boolean[]; send: boolean[] }
    | { kind: 'settle'; pick: number; status: UpdateStatus; fire: boolean[] }
    | { kind: 'fire'; pick: number; fire: boolean[] };

const flags = fc.array(fc.boolean(), {
    maxLength: SLOTS.length,
    minLength: SLOTS.length,
});

const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
        kind: fc.constant('whole' as const),
        other: fc.boolean(),
        slots: flags,
    }),
    fc.record({
        change: flags,
        kind: fc.constant('slots' as const),
        send: flags,
    }),
    fc.record({
        fire: flags,
        kind: fc.constant('settle' as const),
        pick: fc.nat(),
        status: fc.constantFrom<UpdateStatus>('applied', 'cancelled'),
    }),
    fc.record({
        fire: flags,
        kind: fc.constant('fire' as const),
        pick: fc.nat(),
    }),
);

/**
 * Whether `run` puts slot `id` in what plays (`playing`) or in what was sent:
 * a whole run every slot, a slot run the slots it changed, less those it sent
 * that never fired once settled, and while it waits only the fired ones for
 * what plays.
 */
function takes(run: ModelRun, id: string, playing: boolean): boolean {
    if (run.status === 'cancelled') {
        return false;
    }
    if (run.whole) {
        return !playing || run.status === 'applied';
    }
    if (!run.changed.has(id)) {
        return false;
    }
    if (run.status === 'applied') {
        return !run.sent.has(id) || run.fired.has(id);
    }
    return !playing || run.fired.has(id);
}

/** The text each slot holds, from the latest run taking it, or null with no run taking any. */
function modelView(
    runs: ModelRun[],
    playing: boolean,
): { sourceId: string; texts: Record<string, string> } | null {
    const taking = runs.filter((run) =>
        SLOTS.some((id) => takes(run, id, playing)),
    );
    if (taking.length === 0) {
        return null;
    }
    const texts: Record<string, string> = {};
    for (const id of SLOTS) {
        const run = taking.findLast((r) => takes(r, id, playing));
        const text = run?.texts[id];
        if (text !== undefined) {
            texts[id] = text;
        }
    }
    return { sourceId: taking.at(-1)!.sourceId, texts };
}

/** Texts of `texts` in slot order, so the record compares as the ledger keeps it. */
const ordered = (texts: Record<string, string>) =>
    Object.fromEntries(
        SLOTS.filter((id) => id in texts).map((id) => [id, texts[id]]),
    );

/**
 * Drives the ledger and the model through `ops`, keeping to what the engine
 * guarantees: a slot run only over an applied patch with no whole run
 * waiting, fired slots among those sent, and a whole run applying only once
 * every run before it settled.
 */
function runOps(ops: Op[]): void {
    const { engine, ledger } = ledgerWithEngine();
    const runs: ModelRun[] = [];
    let nextText = 0;
    const pending = () =>
        runs
            .map((run, i) => [run, i + 1] as const)
            .filter(([run]) => run.status === 'pending');

    for (const op of ops) {
        if (op.kind === 'whole') {
            const sourceId = op.other ? 'other' : 'song';
            const texts = Object.fromEntries(
                SLOTS.filter((_, i) => op.slots[i]).map((id) => [
                    id,
                    `${id}${nextText++}`,
                ]),
            );
            runs.push({
                changed: new Set(SLOTS),
                fired: new Set(),
                sent: new Set(),
                sourceId,
                status: 'pending',
                texts,
                whole: true,
            });
            submit(
                ledger,
                runs.length,
                snapshotsOf(ordered(texts)),
                'all',
                sourceId,
            );
        } else if (op.kind === 'slots') {
            const latest = modelView(runs, false);
            const base = modelView(runs, true);
            const wholeWaits = runs.some(
                (r) => r.whole && r.status === 'pending',
            );
            if (
                !latest ||
                !base ||
                wholeWaits ||
                latest.sourceId !== base.sourceId
            ) {
                continue;
            }
            const texts = { ...latest.texts };
            const changed = new Set<string>();
            SLOTS.forEach((id, i) => {
                if (op.change[i] && id in texts) {
                    texts[id] = `${id}${nextText++}`;
                    changed.add(id);
                }
            });
            const sent = new Set(
                SLOTS.filter((id, i) => id in texts && op.send[i]),
            );
            runs.push({
                changed,
                fired: new Set(),
                sent,
                sourceId: latest.sourceId,
                status: 'pending',
                texts,
                whole: false,
            });
            submit(
                ledger,
                runs.length,
                snapshotsOf(ordered(texts)),
                [...sent],
                latest.sourceId,
            );
        } else {
            const waiting = pending();
            if (waiting.length === 0) {
                continue;
            }
            const [run, updateId] = waiting[op.pick % waiting.length];
            const fired = run.whole
                ? new Set<string>()
                : new Set(
                      [...run.sent].filter((id) => op.fire[SLOTS.indexOf(id)]),
                  );
            if (op.kind === 'fire') {
                if (run.whole) {
                    continue;
                }
                run.fired = new Set([...run.fired, ...fired]);
                engine.settle(updateId, 'pending', [...run.fired]);
                continue;
            }
            const earlierWaits = runs
                .slice(0, updateId - 1)
                .some((r) => r.status === 'pending');
            if (run.whole && op.status === 'applied' && earlierWaits) {
                continue;
            }
            run.fired = new Set([...run.fired, ...fired]);
            // A slot run applies when any slot fired or it sent none.
            run.status = run.whole
                ? op.status
                : run.fired.size > 0 || run.sent.size === 0
                  ? 'applied'
                  : 'cancelled';
            engine.settle(updateId, run.status, [...run.fired]);
        }

        const latest = modelView(runs, false);
        for (const sourceId of ['song', 'other']) {
            expect(textsOf(ledger.latestSubmitted(sourceId))).toEqual(
                latest?.sourceId === sourceId ? latest.texts : {},
            );
        }
        const played = modelView(runs, true);
        const ledgerPlayed = ledger.played();
        expect(ledgerPlayed && textsOf(ledgerPlayed.snapshots)).toEqual(
            played?.texts ?? null,
        );
        expect(ledgerPlayed?.sourceId ?? null).toBe(played?.sourceId ?? null);
        if (ledgerPlayed) {
            expect(ledgerPlayed.source).toBe(
                assembleSnapshots(ledgerPlayed.snapshots),
            );
        }
        expect(ledger.baseline().sourceId).toBe(played?.sourceId ?? null);
    }
}

describe('UpdateLedger against a per-slot model', () => {
    it('plans from and plays what the model does, whatever order runs settle in', async () => {
        await fc.assert(
            fc.property(fc.array(opArbitrary, { maxLength: 40 }), runOps),
            { numRuns: NUM_RUNS, path: PATH, seed: SEED },
        );
    });
});
