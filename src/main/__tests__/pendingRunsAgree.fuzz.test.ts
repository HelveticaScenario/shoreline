import type { UpdateOutcome } from '@modular/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
    PendingRuns,
    type RunSettlement,
} from '../../renderer/app/pendingRuns';
import { UpdateLedger } from '../updateLedger';
import { snapshotsOf, submit, textsOf } from './updateLedgerFixture';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 400);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const SLOTS = ['bass', 'drums', 'lead', 'pad'];

type Texts = Record<string, string>;

interface SimRun {
    id: number;
    whole: boolean;
    texts: Texts;
    sent: Set<string>;
    fired: Set<string>;
    /** Sent slots that left the queue without firing. */
    dropped: Set<string>;
}

type Op =
    | { kind: 'slots'; change: boolean[]; delay: number }
    | { kind: 'whole'; delay: number }
    | { kind: 'advance'; by: number }
    | { kind: 'cancel' };

const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            change: fc.array(fc.boolean(), {
                maxLength: SLOTS.length,
                minLength: SLOTS.length,
            }),
            delay: fc.integer({ max: 3, min: 0 }),
            kind: fc.constant('slots' as const),
        }),
        weight: 4,
    },
    {
        arbitrary: fc.record({
            delay: fc.integer({ max: 3, min: 0 }),
            kind: fc.constant('whole' as const),
        }),
        weight: 1,
    },
    {
        arbitrary: fc.record({
            by: fc.integer({ max: 3, min: 1 }),
            kind: fc.constant('advance' as const),
        }),
        weight: 3,
    },
    {
        arbitrary: fc.record({ kind: fc.constant('cancel' as const) }),
        weight: 1,
    },
);

/**
 * The engine as the audio thread keeps it: one queue entry per slot, which a
 * newer run's update to that slot replaces, and at most one whole update,
 * which lands only once every slot update queued before it fired.
 */
class Engine {
    readonly runs: SimRun[] = [];
    playing: Texts = {};
    private now = 0;
    private readonly queue = new Map<string, { run: SimRun; at: number }>();
    private whole: { run: SimRun; at: number } | null = null;
    private applied = 0;
    private cancelled = 0;

    get waiting(): boolean {
        return this.queue.size > 0 || this.whole !== null;
    }

    /** What every run submitted so far adds up to, cancelled ones left out. */
    latest(): Texts {
        return { ...this.playing, ...this.queuedTexts() };
    }

    slotRun(texts: Texts, sent: Set<string>, delay: number): SimRun {
        const run = this.add(false, texts, sent);
        for (const slot of sent) {
            const old = this.queue.get(slot);
            old?.run.dropped.add(slot);
            this.queue.set(slot, { at: this.now + delay, run });
        }
        return run;
    }

    wholeRun(texts: Texts, delay: number): SimRun {
        const run = this.add(true, texts, new Set());
        const slotsAt = Math.max(
            -Infinity,
            ...[...this.queue.values()].map((entry) => entry.at),
        );
        this.whole = { at: Math.max(this.now + delay, slotsAt), run };
        return run;
    }

    advance(by: number): void {
        this.now += by;
        const due = [...this.queue]
            .filter(([, entry]) => entry.at <= this.now)
            .sort(([, a], [, b]) => a.at - b.at);
        for (const [slot, { run }] of due) {
            this.queue.delete(slot);
            run.fired.add(slot);
            this.playing[slot] = run.texts[slot];
        }
        if (this.whole && this.whole.at <= this.now) {
            this.playing = { ...this.whole.run.texts };
            this.applied = this.whole.run.id;
            this.whole = null;
        }
    }

    cancel(): void {
        for (const { run } of this.queue.values()) {
            for (const slot of run.sent) {
                if (!run.fired.has(slot)) {
                    run.dropped.add(slot);
                }
            }
        }
        this.queue.clear();
        if (this.whole) {
            this.cancelled = this.whole.run.id;
            this.whole = null;
        }
    }

    updateOutcomes(ids: number[]): UpdateOutcome[] {
        return ids.map((updateId) => {
            const run = this.runs[updateId - 1];
            if (run.whole) {
                const status =
                    this.applied >= updateId
                        ? 'applied'
                        : this.cancelled >= updateId
                          ? 'cancelled'
                          : 'pending';
                return { firedSlots: [], status, updateId };
            }
            const settled = [...run.sent].every(
                (slot) => run.fired.has(slot) || run.dropped.has(slot),
            );
            const status = !settled
                ? 'pending'
                : run.fired.size > 0 || run.sent.size === 0
                  ? 'applied'
                  : 'cancelled';
            return { firedSlots: [...run.fired], status, updateId };
        });
    }

    private add(whole: boolean, texts: Texts, sent: Set<string>): SimRun {
        const run: SimRun = {
            dropped: new Set(),
            fired: new Set(),
            id: this.runs.length + 1,
            sent,
            texts,
            whole,
        };
        this.runs.push(run);
        return run;
    }

    private queuedTexts(): Texts {
        if (this.whole) {
            return this.whole.run.texts;
        }
        return Object.fromEntries(
            [...this.queue].map(([slot, { run }]) => [slot, run.texts[slot]]),
        );
    }
}

/**
 * The slot texts the renderer shows as playing, kept as the run UI keeps
 * them: a shown run's slots, but for the held ones, and the fired slots of
 * a run settling after a newer one was shown.
 */
function shownTexts() {
    let shown: Texts = {};
    return {
        get: () => shown,
        show(texts: Texts, held: ReadonlySet<string>, whole: boolean) {
            const next: Texts = whole ? { ...texts } : { ...shown, ...texts };
            for (const slot of held) {
                if (slot in shown) {
                    next[slot] = shown[slot];
                }
            }
            shown = next;
        },
        late(texts: Texts, fired: readonly string[]) {
            for (const slot of fired) {
                shown[slot] = texts[slot];
            }
        },
    };
}

function runOps(ops: Op[]): void {
    const engine = new Engine();
    const ledger = new UpdateLedger(engine);
    const pending = new PendingRuns<SimRun>();
    const screen = shownTexts();
    const running = { bufferId: 'song.sl', sourceId: 'song' };
    let nextText = 0;

    const apply = (settlement: RunSettlement<SimRun>) => {
        const run = settlement.run.payload;
        if (settlement.kind === 'show') {
            screen.show(run.texts, settlement.heldSlots, run.whole);
        } else if (settlement.kind === 'late') {
            screen.late(run.texts, settlement.firedSlots);
        }
    };

    const whole = (delay: number) => {
        const texts = Object.fromEntries(
            SLOTS.map((slot) => [slot, `${slot}${nextText++}`]),
        );
        const run = engine.wholeRun(texts, delay);
        submit(ledger, run.id, snapshotsOf(texts), 'all');
        pending.add({
            payload: run,
            running,
            sentSlots: null,
            updateId: run.id,
        });
    };

    whole(0);
    engine.advance(1);
    for (const op of ops) {
        if (op.kind === 'slots') {
            const texts = engine.latest();
            const sent = new Set<string>();
            SLOTS.forEach((slot, i) => {
                if (op.change[i]) {
                    texts[slot] = `${slot}${nextText++}`;
                    sent.add(slot);
                }
            });
            const blocked = engine.waiting && engine.runs.at(-1)!.whole;
            if (blocked || sent.size === 0) {
                continue;
            }
            const run = engine.slotRun(texts, sent, op.delay);
            submit(ledger, run.id, snapshotsOf(texts), [...sent]);
            if (op.delay === 0) {
                // An immediate slot update fires on the next audio callback,
                // before any later command reaches the engine.
                engine.advance(0);
                screen.show(
                    texts,
                    pending.showNow(run.id, running, [...sent]),
                    false,
                );
            } else {
                pending.add({
                    payload: run,
                    running,
                    sentSlots: [...sent],
                    updateId: run.id,
                });
            }
        } else if (op.kind === 'whole') {
            whole(op.delay);
        } else if (op.kind === 'advance') {
            engine.advance(op.by);
        } else {
            engine.cancel();
        }
        for (const settlement of pending.settle(
            engine.updateOutcomes(pending.ids()),
        )) {
            apply(settlement);
        }
        expect(textsOf(ledger.played()!.snapshots)).toEqual(engine.playing);
        if (!engine.waiting && pending.size === 0) {
            expect(screen.get()).toEqual(engine.playing);
        }
    }
}

describe('the renderer and the main thread settle runs alike', () => {
    it('show what the engine plays once nothing waits', async () => {
        await fc.assert(
            fc.property(fc.array(opArbitrary, { maxLength: 30 }), (ops) => {
                runOps(ops);
            }),
            { numRuns: NUM_RUNS, path: PATH, seed: SEED },
        );
    });
});
