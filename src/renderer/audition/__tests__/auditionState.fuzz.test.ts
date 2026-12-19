import * as fc from 'fast-check';
import { describe, expect, it, test } from 'vitest';
import type { AuditionMark } from '../../../shared/auditionTypes';
import { PendingRuns } from '../../app/pendingRuns';
import {
    type AuditionPlay,
    IDLE_AUDITION,
    createAuditionStore,
} from '../auditionState';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 300);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const NODES: AuditionMark[] = [
    { label: 'intro', nodeId: 'u1' },
    { by: 'Ana', label: 'drop', nodeId: 'u2' },
];

type Op =
    /** A run committed: an audition of `NODES[node]`, or the buffer when
     *  `node` is null; waiting for its bar when `queued`. */
    | { op: 'submit'; node: number | null; queued: boolean }
    /** The engine settles the waiting runs `picks` choose, each landing or
     *  cancelled, answered in one poll. */
    | { op: 'settle'; picks: { pick: number; lands: boolean }[] }
    | { op: 'stop' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            node: fc.option(fc.nat(NODES.length - 1), { nil: null }),
            op: fc.constant('submit' as const),
            queued: fc.boolean(),
        }),
        weight: 5,
    },
    {
        arbitrary: fc.record({
            op: fc.constant('settle' as const),
            picks: fc.array(
                fc.record({ lands: fc.boolean(), pick: fc.nat(7) }),
                { maxLength: 3, minLength: 1 },
            ),
        }),
        weight: 5,
    },
    { arbitrary: fc.constant({ op: 'stop' as const }), weight: 1 },
);

/**
 * The engine as heard: the newest run landed since the last stop plays,
 * and the newest run still waiting is queued when it is newer than that.
 */
class EngineModel {
    private landed: { id: number; play: AuditionPlay } | null = null;
    readonly waiting = new Map<number, AuditionPlay>();

    land(id: number, play: AuditionPlay): void {
        this.waiting.delete(id);
        if (this.landed === null || id > this.landed.id) {
            this.landed = { id, play };
        }
    }

    cancel(id: number): void {
        this.waiting.delete(id);
    }

    stop(): void {
        this.landed = null;
        this.waiting.clear();
    }

    get sounding(): AuditionPlay | null {
        return this.landed?.play ?? null;
    }

    get queued(): AuditionPlay | null {
        const newest = Math.max(-1, ...this.waiting.keys());
        return newest > (this.landed?.id ?? -1)
            ? this.waiting.get(newest)!
            : null;
    }
}

type Payload = { play: AuditionPlay };

/**
 * The runs waiting and the store, fed as `usePatchRunner` feeds them: a run
 * shown publishes what it plays, and every change to the waiting runs
 * publishes the newest one after it as queued.
 */
function screen() {
    const store = createAuditionStore();
    const runs = new PendingRuns<Payload>();
    const running = { bufferId: 'song.sl', sourceId: 'song' };
    const publish = (sounding?: AuditionPlay) =>
        store.publish(runs.newestWaiting(), sounding);
    return {
        runs,
        store,
        submit(
            updateId: number | undefined,
            play: AuditionPlay,
            queued: boolean,
        ) {
            if (queued && updateId !== undefined) {
                runs.add({
                    payload: { play },
                    running,
                    sentSlots: null,
                    updateId,
                });
                publish();
            } else {
                runs.showNow(updateId, running);
                publish(play);
            }
        },
        settle(outcomes: ReadonlyMap<number, boolean>) {
            const settlements = runs.settle(
                [...outcomes].map(([updateId, lands]) => ({
                    firedSlots: [],
                    status: lands ? 'applied' : 'cancelled',
                    updateId,
                })),
            );
            for (const settlement of settlements) {
                publish(
                    settlement.kind === 'show'
                        ? settlement.run.payload.play
                        : undefined,
                );
            }
        },
        stop() {
            runs.clear();
            store.set(IDLE_AUDITION);
        },
    };
}

/** Plays `ops` through `screen` against the engine model. */
function runScenario(ops: Op[]): void {
    const shown = screen();
    const engine = new EngineModel();
    let nextId = 1;
    for (const op of ops) {
        if (op.op === 'submit') {
            const play = op.node === null ? 'buffer' : NODES[op.node];
            const updateId = nextId++;
            shown.submit(updateId, play, op.queued);
            if (op.queued) {
                engine.waiting.set(updateId, play);
            } else {
                engine.land(updateId, play);
            }
        } else if (op.op === 'settle') {
            const ids = shown.runs.ids();
            const outcomes = new Map<number, boolean>();
            for (const { lands, pick } of op.picks) {
                if (ids.length > 0) {
                    outcomes.set(ids[pick % ids.length], lands);
                }
            }
            for (const [id, lands] of outcomes) {
                if (lands) {
                    engine.land(id, engine.waiting.get(id)!);
                } else {
                    engine.cancel(id);
                }
            }
            shown.settle(outcomes);
        } else {
            shown.stop();
            engine.stop();
        }
        const state = shown.store.getSnapshot();
        expect(state.sounding).toEqual(engine.sounding);
        expect(state.queued).toEqual(engine.queued);
    }
}

describe('audition state', () => {
    it('sounds the newest landed run and queues the newest waiting one, as the engine plays them', async () => {
        await fc.assert(
            fc.property(
                fc.array(opArb, { maxLength: 40, size: 'max' }),
                runScenario,
            ),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    });

    test('an immediate run with no update id sounds at once', () => {
        const shown = screen();
        shown.submit(undefined, NODES[0], false);
        expect(shown.store.getSnapshot()).toEqual({
            queued: null,
            sounding: NODES[0],
        });
    });

    test('a cancelled Back keeps the audition sounding', () => {
        const shown = screen();
        shown.submit(1, NODES[1], false);
        shown.submit(2, 'buffer', true);
        expect(shown.store.getSnapshot().queued).toBe('buffer');
        shown.settle(new Map([[2, false]]));
        expect(shown.store.getSnapshot()).toEqual({
            queued: null,
            sounding: NODES[1],
        });
    });

    test('tells listeners only when what sounds or is queued changes', () => {
        const store = createAuditionStore();
        let heard = 0;
        store.subscribe(() => heard++);
        store.set({ queued: null, sounding: { ...NODES[0] } });
        store.set({ queued: null, sounding: { ...NODES[0] } });
        expect(heard).toBe(1);
    });
});
