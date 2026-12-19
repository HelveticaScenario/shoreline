import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assembleSnapshots, type CommittedSlot } from '../../dsl/slotRegistry';
import {
    ledgerWithEngine,
    slot,
    snapshotsOf,
    submit,
} from '../../__tests__/updateLedgerFixture';
import type { PlayedSubmission } from '../../updateLedger';
import { HistoryRecorder } from '../historyRecorder';
import { CONTROL_WINDOW_MS, type HeadNode } from '../historyRecorderTypes';
import {
    MemoryStore,
    recorderModel,
    type ModelEvent,
    type NodeRef,
} from './historyRecorderModel';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 60);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

type Buffer = 'a' | 'b';
const FILES: Record<Buffer, string> = { a: '/ws/a.sl', b: '/ws/b.sl' };
const SLOTS = ['x', 'y', 'k1', 'k2'];
const INITIAL = snapshotsOf({ k1: 'k1=0', k2: 'k2=0', x: 'x=0', y: 'y=0' });
const DISK = new Map([
    [FILES.a, assembleSnapshots(INITIAL)],
    [FILES.b, assembleSnapshots(snapshotsOf({ x: 'x=0' }))],
]);
/** Steps that never sum to the control window, so no edit lands on its edge. */
const POLL_STEP_MS = 251;
const WAIT_MS = 3_001;

type Op =
    | { op: 'run'; buffer: Buffer; values: number[]; whole: boolean }
    | {
          op: 'audition';
          buffer: Buffer;
          pick: number;
          differ: boolean;
          whole: boolean;
      }
    | { op: 'back'; buffer: Buffer }
    | { op: 'restore'; buffer: Buffer; pick: number }
    | { op: 'settle'; pick: number; applied: boolean; fired: number }
    | { op: 'control'; key: 'k1' | 'k2'; value: number }
    | { op: 'poll' }
    | { op: 'wait' }
    | { op: 'stop' };

const bufferArb = fc.constantFrom<Buffer>('a', 'a', 'b');

const opArb: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            buffer: bufferArb,
            op: fc.constant('run' as const),
            values: fc.array(fc.nat(2), { maxLength: 4, minLength: 4 }),
            whole: fc.boolean(),
        }),
        weight: 4,
    },
    {
        arbitrary: fc.record({
            buffer: bufferArb,
            differ: fc.boolean(),
            op: fc.constant('audition' as const),
            pick: fc.nat(),
            whole: fc.boolean(),
        }),
        weight: 4,
    },
    {
        arbitrary: fc.record({
            buffer: bufferArb,
            op: fc.constant('back' as const),
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({
            buffer: bufferArb,
            op: fc.constant('restore' as const),
            pick: fc.nat(),
        }),
        weight: 1,
    },
    {
        arbitrary: fc.record({
            applied: fc.oneof(
                { arbitrary: fc.constant(true), weight: 4 },
                { arbitrary: fc.constant(false), weight: 1 },
            ),
            fired: fc.oneof(
                { arbitrary: fc.constant(15), weight: 3 },
                { arbitrary: fc.nat(15), weight: 1 },
            ),
            op: fc.constant('settle' as const),
            pick: fc.nat(),
        }),
        weight: 8,
    },
    {
        arbitrary: fc.record({
            key: fc.constantFrom('k1' as const, 'k2' as const),
            op: fc.constant('control' as const),
            value: fc.nat(2),
        }),
        weight: 4,
    },
    { arbitrary: fc.constant({ op: 'poll' as const }), weight: 3 },
    { arbitrary: fc.constant({ op: 'wait' as const }), weight: 2 },
    { arbitrary: fc.constant({ op: 'stop' as const }), weight: 1 },
);

/** Lets the recorder's queued work run. */
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

function withSlot(
    snapshots: ReadonlyMap<string, CommittedSlot>,
    id: string,
    text: string,
): Map<string, CommittedSlot> {
    const next = new Map(snapshots);
    next.set(id, slot(id, text, snapshots.get(id)?.order ?? next.size));
    return next;
}

function setup() {
    const { engine, ledger } = ledgerWithEngine();
    const store = new MemoryStore(DISK);
    const recorder = new HistoryRecorder({
        ledger,
        transport: () => ({ bar: 3, bpm: 120 }),
    });
    recorder.setStore(store);
    /** The slots of every text a run or control edit made, by text. */
    const slotsOf = new Map<string, ReadonlyMap<string, CommittedSlot>>(
        [...DISK.values()].map((text, i) => [
            text,
            i === 0 ? INITIAL : snapshotsOf({ x: 'x=0' }),
        ]),
    );
    let nextId = 1;
    let lastBuffer: Buffer | null = null;
    /** Submits a run; one of another buffer than the last is a buffer switch, sent whole. */
    const run = (
        buffer: Buffer,
        snapshots: ReadonlyMap<string, CommittedSlot>,
        slots: 'all' | string[],
        plays?: HeadNode,
    ) => {
        const id = nextId++;
        const sent = buffer === lastBuffer ? slots : 'all';
        lastBuffer = buffer;
        const source = assembleSnapshots(snapshots);
        slotsOf.set(source, snapshots);
        recorder.noteSubmitted(id, {
            filePath: FILES[buffer],
            sourceId: buffer,
            ...(plays ? { plays } : {}),
        });
        submit(ledger, id, snapshots, sent, buffer);
        return { id, sent };
    };
    /** The written updates of `buffer`'s history, its root last. */
    const targets = async (buffer: Buffer): Promise<HeadNode[]> => {
        const history = (await store.open(FILES[buffer]))!;
        return [
            ...store.updates(FILES[buffer]),
            { id: history.rootId, src: DISK.get(FILES[buffer])! },
        ];
    };
    const head = async (buffer: Buffer) =>
        (await store.open(FILES[buffer]))!.updateHead;
    return {
        engine,
        head,
        ledger,
        lastId: () => nextId - 1,
        recorder,
        run,
        slotsOf,
        store,
        targets,
    };
}

/** `targets`' `pick`th node as the model refers to it: the root, or its index among the updates. */
const refOf = (pick: number, count: number): NodeRef =>
    pick === count - 1 ? 'root' : pick;

async function runScenario(ops: Op[]): Promise<void> {
    vi.clearAllTimers();
    const t = setup();
    const { engine, ledger, recorder, store } = t;
    const events: ModelEvent[] = [];
    /** The node each audition plays, by update id. */
    const auditions = new Map<number, NodeRef>();
    let key: string | undefined;
    ledger.watchPlayed((played: PlayedSubmission | null, revised) => {
        if (played) {
            t.slotsOf.set(played.source, played.snapshots);
        }
        events.push({
            control: revised ? key : undefined,
            kind: 'played',
            played: played && {
                file: played.sourceId
                    ? FILES[played.sourceId as Buffer]
                    : undefined,
                source: played.source,
            },
            ts: Date.now(),
            ...(played && !revised
                ? {
                      updateId: played.updateId,
                      ...(auditions.has(played.updateId)
                          ? { plays: auditions.get(played.updateId) }
                          : {}),
                  }
                : {}),
        });
    });
    let pending: { id: number; sent: 'all' | string[] }[] = [];

    for (const op of ops) {
        switch (op.op) {
            case 'run': {
                let snapshots = ledger.latestSubmitted(op.buffer);
                if (snapshots.size === 0) {
                    snapshots = t.slotsOf.get(DISK.get(FILES[op.buffer])!)!;
                }
                const changed = SLOTS.filter((id, i) => op.values[i] > 0);
                for (const id of changed) {
                    snapshots = withSlot(
                        snapshots,
                        id,
                        `${id}=${op.values[SLOTS.indexOf(id)]}`,
                    );
                }
                pending.push(
                    t.run(
                        op.buffer,
                        snapshots,
                        op.whole || changed.length === 0 ? 'all' : changed,
                    ),
                );
                break;
            }
            case 'audition': {
                const targets = await t.targets(op.buffer);
                const pick = op.pick % targets.length;
                const plays = targets[pick];
                let snapshots = t.slotsOf.get(plays.src)!;
                if (op.differ) {
                    snapshots = withSlot(snapshots, 'x', 'x=9');
                }
                const submitted = t.run(
                    op.buffer,
                    snapshots,
                    op.whole ? 'all' : [...snapshots.keys()],
                    plays,
                );
                auditions.set(submitted.id, refOf(pick, targets.length));
                pending.push(submitted);
                break;
            }
            case 'back': {
                const head = await t.head(op.buffer);
                const snapshots = head && t.slotsOf.get(head.src);
                if (snapshots) {
                    pending.push(t.run(op.buffer, snapshots, 'all'));
                }
                break;
            }
            case 'restore': {
                const file = FILES[op.buffer];
                const targets = await t.targets(op.buffer);
                const pick = op.pick % targets.length;
                const history = (await store.open(file))!;
                await recorder.withStore(async () => {
                    recorder.branchFrom(history, targets[pick]);
                }, true);
                events.push({
                    after: t.lastId(),
                    file,
                    kind: 'branch',
                    node: refOf(pick, targets.length),
                });
                break;
            }
            case 'settle': {
                if (pending.length === 0) {
                    break;
                }
                const [run] = pending.splice(op.pick % pending.length, 1);
                const heads = [await t.head('a'), await t.head('b')];
                const fired =
                    run.sent === 'all'
                        ? []
                        : run.sent.filter((_, i) => (op.fired >> i) & 1);
                engine.settle(
                    run.id,
                    op.applied ? 'applied' : 'cancelled',
                    fired,
                );
                ledger.played();
                await drain();
                if (
                    ledger.played()?.updateId === run.id &&
                    auditions.has(run.id)
                ) {
                    expect([await t.head('a'), await t.head('b')]).toEqual(
                        heads,
                    );
                }
                break;
            }
            case 'control': {
                const played = ledger.played();
                // A control edit made while an audition plays revises the
                // buffer's return point, never what plays.
                if (!played || auditions.has(played.updateId)) {
                    break;
                }
                key = op.key;
                recorder.controlEdit({ key }, () =>
                    ledger.revise(({ snapshots }) => {
                        const next = withSlot(
                            snapshots,
                            op.key,
                            `${op.key}=${op.value}`,
                        );
                        const source = assembleSnapshots(next);
                        t.slotsOf.set(source, next);
                        return { snapshots: next, source };
                    }),
                );
                key = undefined;
                break;
            }
            case 'poll':
                await vi.advanceTimersByTimeAsync(POLL_STEP_MS);
                break;
            case 'wait':
                await vi.advanceTimersByTimeAsync(WAIT_MS);
                break;
            case 'stop':
                ledger.clear();
                pending = [];
                break;
        }
        await drain();
    }
    await recorder.flush();
    const expected = recorderModel(events, DISK, CONTROL_WINDOW_MS);
    expect(store.written('u')).toEqual(expected.updates);
}

beforeEach(() => {
    vi.useFakeTimers({
        now: 0,
        toFake: [
            'setTimeout',
            'clearTimeout',
            'setInterval',
            'clearInterval',
            'Date',
        ],
    });
});
afterEach(() => {
    vi.useRealTimers();
});

describe('HistoryRecorder auditions', () => {
    it('sounds an auditioned node without moving the head, as the model does', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(opArb, { maxLength: 50, minLength: 15, size: 'max' }),
                runScenario,
            ),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    }, 600_000);

    /** Lands run `id` whole and lets the recorder catch up. */
    async function land(t: ReturnType<typeof setup>, id: number) {
        t.engine.settle(id, 'applied');
        t.ledger.played();
        await t.recorder.flush();
    }

    const runText = (t: ReturnType<typeof setup>, x: string) =>
        t.run('a', withSlot(INITIAL, 'x', x), 'all').id;

    it('sounds a matching audition as its node and adds nothing', async () => {
        const t = setup();
        await land(t, runText(t, 'x=1'));
        await land(t, runText(t, 'x=2'));
        const [first, second] = t.store.updates(FILES.a);
        await land(t, t.run('a', t.slotsOf.get(first.src)!, 'all', first).id);
        const history = (await t.store.open(FILES.a))!;
        expect(t.recorder.soundingIn(history)).toEqual(first);
        expect(history.updateHead).toEqual(second);
        expect(t.store.updates(FILES.a)).toHaveLength(2);
    });

    it('adds an update following the node for an audition that plays other text', async () => {
        const t = setup();
        await land(t, runText(t, 'x=1'));
        await land(t, runText(t, 'x=2'));
        const [first, second] = t.store.updates(FILES.a);
        const held = withSlot(t.slotsOf.get(first.src)!, 'y', 'y=7');
        await land(t, t.run('a', held, 'all', first).id);
        const records = t.store.records();
        expect(records.at(-1)).toMatchObject({
            p: [first.id],
            src: assembleSnapshots(held),
            t: 'u',
        });
        const history = (await t.store.open(FILES.a))!;
        expect(t.recorder.soundingIn(history)?.id).toBe(records.at(-1)!.id);
        expect(history.updateHead).toEqual(second);
    });

    it('plays the head again on Back, adding nothing', async () => {
        const t = setup();
        await land(t, runText(t, 'x=1'));
        await land(t, runText(t, 'x=2'));
        const [first, second] = t.store.updates(FILES.a);
        await land(t, t.run('a', t.slotsOf.get(first.src)!, 'all', first).id);
        await land(t, t.run('a', t.slotsOf.get(second.src)!, 'all').id);
        const history = (await t.store.open(FILES.a))!;
        expect(t.recorder.soundingIn(history)).toEqual(second);
        expect(t.store.updates(FILES.a)).toHaveLength(2);
    });

    it('keeps a restore for the next buffer run through an audition', async () => {
        const t = setup();
        await land(t, runText(t, 'x=1'));
        await land(t, runText(t, 'x=2'));
        const [first, second] = t.store.updates(FILES.a);
        const history = (await t.store.open(FILES.a))!;
        t.recorder.branchFrom(history, first);
        const root = { id: history.rootId, src: DISK.get(FILES.a)! };
        await land(t, t.run('a', INITIAL, 'all', root).id);
        expect(t.recorder.soundingIn(history)).toEqual(root);
        expect(history.updateHead).toEqual(second);
        await land(t, runText(t, 'x=3'));
        expect(t.store.records().at(-1)).toMatchObject({ p: [first.id] });
    });
});
