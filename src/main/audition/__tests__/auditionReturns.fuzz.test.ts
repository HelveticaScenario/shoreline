import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { registryFor } from '../../committedSlots';
import { assembleSnapshots } from '../../dsl/slotRegistry';
import {
    snapshotsOf,
    submit,
    textsOf,
    wholeOutcomes,
} from '../../__tests__/updateLedgerFixture';
import { UpdateLedger } from '../../updateLedger';
import { AuditionReturns } from '../auditionReturns';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 150);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

type Buffer = 'a' | 'b';
type Texts = Record<string, string>;

type Op =
    | { op: 'run'; audition: boolean; buffer: Buffer; value: number }
    | { op: 'land'; pick: number }
    | { op: 'cancel'; pick: number }
    | { op: 'stop' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            audition: fc.boolean(),
            buffer: fc.constantFrom<Buffer>('a', 'a', 'a', 'b'),
            op: fc.constant('run' as const),
            value: fc.nat(3),
        }),
        weight: 5,
    },
    {
        arbitrary: fc.record({
            op: fc.constant('land' as const),
            pick: fc.nat(),
        }),
        weight: 4,
    },
    {
        arbitrary: fc.record({
            op: fc.constant('cancel' as const),
            pick: fc.nat(),
        }),
        weight: 1,
    },
    { arbitrary: fc.constant({ op: 'stop' as const }), weight: 1 },
);

interface ModelRun {
    id: number;
    audition: boolean;
    sourceId: Buffer;
    texts: Texts;
}

/**
 * The return point as intended, over an engine that applies whole runs in
 * order: the first audition holds what plays and the newest buffer run
 * waiting to (nothing when neither exists), each buffer run submitted while
 * held joins them, and the point is the newest not cancelled. A stop, every
 * held audition cancelled, or a buffer run landing after every audition
 * releases it.
 */
class Model {
    runs: ModelRun[] = [];
    applied = 0;
    cancelled = 0;
    held: { since: number; candidates: ModelRun[] } | null = null;
    auditions = new Set<number>();
    lastRun: ModelRun | null = null;

    status(id: number): 'applied' | 'cancelled' | 'pending' {
        return this.applied >= id
            ? 'applied'
            : this.cancelled >= id
              ? 'cancelled'
              : 'pending';
    }

    played(): ModelRun | null {
        return (
            this.runs.findLast((run) => this.status(run.id) === 'applied') ??
            null
        );
    }

    follow(): void {
        const played = this.played();
        if (!played) {
            if (!this.runs.some((run) => this.status(run.id) === 'pending')) {
                this.stop();
            }
            return;
        }
        for (const id of this.auditions) {
            if (
                id < played.id ||
                (id > played.id && this.status(id) === 'cancelled')
            ) {
                this.auditions.delete(id);
            }
        }
        if (
            this.held &&
            (this.auditions.size === 0 ||
                (!this.auditions.has(played.id) && played.id > this.held.since))
        ) {
            this.held = null;
        }
    }

    submit(run: ModelRun): void {
        this.follow();
        this.point();
        if (!run.audition) {
            this.lastRun = run;
            this.held?.candidates.push(run);
        } else if (this.held) {
            this.held.since = run.id;
            this.auditions.add(run.id);
        } else {
            const played = this.played();
            const candidates = played ? [played] : [];
            if (this.lastRun && this.lastRun.id > (played?.id ?? 0)) {
                candidates.push(this.lastRun);
            }
            this.held = { candidates, since: run.id };
            this.auditions.add(run.id);
        }
        this.runs.push(run);
    }

    /** The point held, dropping the runs the engine cancelled. */
    point(): { since: number; run: ModelRun | null } | null {
        this.follow();
        if (!this.held) {
            return null;
        }
        this.held.candidates = this.held.candidates.filter(
            (run) => this.status(run.id) !== 'cancelled',
        );
        return {
            run: this.held.candidates.at(-1) ?? null,
            since: this.held.since,
        };
    }

    stop(): void {
        this.lastRun = null;
        this.runs = [];
        this.held = null;
        this.auditions.clear();
    }

    /** The slot texts `buffer`'s next buffer run plans against. */
    planned(buffer: Buffer): Texts {
        const held = this.point();
        if (held) {
            return held.run?.sourceId === buffer ? held.run.texts : {};
        }
        const latest = this.runs.findLast(
            (run) => this.status(run.id) !== 'cancelled',
        );
        return latest?.sourceId === buffer ? latest.texts : {};
    }
}

function runScenario(ops: Op[]): void {
    const model = new Model();
    const engine = { applied: 0, cancelled: 0 };
    const ledger = new UpdateLedger(wholeOutcomes(engine));
    const returns = new AuditionReturns(ledger);
    let nextId = 1;

    const pending = () =>
        model.runs.filter((run) => model.status(run.id) === 'pending');

    for (const op of ops) {
        switch (op.op) {
            case 'run': {
                const id = nextId++;
                const planned = textsOf(
                    registryFor(ledger, op.buffer, returns).snapshots,
                );
                expect(planned).toEqual(model.planned(op.buffer));
                const texts: Texts = op.audition
                    ? { x: `node${op.value}`, y: `node${id}` }
                    : { ...planned, [`s${op.value}`]: `${op.buffer}${id}` };
                const snapshots = snapshotsOf(texts);
                const run = {
                    snapshots,
                    source: assembleSnapshots(snapshots),
                    sourceId: op.buffer,
                };
                returns.noteSubmitted(
                    id,
                    op.audition
                        ? { audition: { label: 'n', nodeId: 'n' } }
                        : {},
                    run,
                );
                submit(ledger, id, snapshots, 'all', op.buffer);
                model.submit({
                    audition: op.audition,
                    id,
                    sourceId: op.buffer,
                    texts,
                });
                break;
            }
            case 'land': {
                const waiting = pending();
                if (waiting.length > 0) {
                    const { id } = waiting[op.pick % waiting.length];
                    engine.applied = model.applied = id;
                }
                break;
            }
            case 'cancel': {
                const waiting = pending();
                if (waiting.length > 0) {
                    const { id } = waiting[op.pick % waiting.length];
                    engine.cancelled = model.cancelled = id;
                }
                break;
            }
            case 'stop':
                model.stop();
                ledger.clear();
                break;
        }
        const held = returns.returnPoint();
        const expected = model.point();
        expect(
            held && {
                since: held.since,
                source: held.point?.source ?? null,
                sourceId: held.point?.sourceId ?? null,
                texts: held.point && textsOf(held.point.snapshots),
            },
        ).toEqual(
            expected && {
                since: expected.since,
                source:
                    expected.run &&
                    assembleSnapshots(snapshotsOf(expected.run.texts)),
                sourceId: expected.run?.sourceId ?? null,
                texts: expected.run?.texts ?? null,
            },
        );
        const played = model.played();
        expect(returns.playingAudition() !== null).toBe(
            played?.audition === true && model.auditions.has(played.id),
        );
        for (const buffer of ['a', 'b'] as const) {
            expect(
                textsOf(registryFor(ledger, buffer, returns).snapshots),
            ).toEqual(model.planned(buffer));
        }
    }
}

describe('AuditionReturns', () => {
    it('holds the buffer’s return point and plans against it, as the model does', async () => {
        await fc.assert(
            fc.property(
                fc.array(opArb, { maxLength: 40, minLength: 10, size: 'max' }),
                runScenario,
            ),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    });
});
