import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayedSubmission } from '../../committedSlots';
import type { CommittedSlot } from '../../dsl/slotRegistry';
import {
    playedRunsWithEngine,
    slot,
    sliderText,
    snapshotsOf,
} from '../../__tests__/playedRunsFixture';
import { localHistory } from '../historyAccess';
import { HistoryRecorder } from '../historyRecorder';
import { CONTROL_WINDOW_MS } from '../historyRecorderTypes';
import {
    MemoryStore,
    recorderModel,
    type ModelEvent,
} from './historyRecorderModel';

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

/** The file of each buffer by source id; `untitled-1` has none until it is saved. */
const FILES: Record<string, string> = { a: '/ws/a.sl', b: '/ws/b.sl' };
const UNTITLED = 'untitled-1';
const SAVED_AS = '/ws/c.sl';
type Source = 'a' | 'b' | typeof UNTITLED;
const SLOTS = ['x', 'y', 'const:k1', 'const:k2'];
/** Slot `id` holding `value`: a slider for a `const`, else plain text. */
const textOf = (id: string, value: number) =>
    id.startsWith('const:')
        ? sliderText(id.slice('const:'.length), value)
        : `${id}=${value}`;
const INITIAL = snapshotsOf(
    Object.fromEntries(SLOTS.map((id) => [id, textOf(id, 0)])),
);
/** Steps that never sum to the control window, so no edit lands on its edge. */
const POLL_STEP_MS = 251;
const WAIT_MS = 3_001;

type Op =
    | {
          op: 'run';
          source: Source;
          slots: string[];
          values: number[];
      }
    | { op: 'settle'; applied: boolean }
    | { op: 'control'; key: 'k1' | 'k2'; value: number; codeOnly: boolean }
    | { op: 'poll' }
    | { op: 'wait' }
    | { op: 'stop' }
    | { op: 'star'; source: Source }
    | { op: 'restore'; source: Source; pick: number }
    | { op: 'undoRestore'; source: Source }
    | { op: 'saveUntitled' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            op: fc.constant('run' as const),
            slots: fc.subarray(SLOTS, { minLength: 1 }),
            source: fc.constantFrom<Source>('a', 'a', 'b', UNTITLED),
            values: fc.array(fc.nat(2), { maxLength: 4, minLength: 4 }),
        }),
        weight: 4,
    },
    {
        arbitrary: fc.record({
            applied: fc.oneof(
                { arbitrary: fc.constant(true), weight: 4 },
                { arbitrary: fc.constant(false), weight: 1 },
            ),
            op: fc.constant('settle' as const),
        }),
        weight: 6,
    },
    {
        arbitrary: fc.record({
            codeOnly: fc.oneof(
                { arbitrary: fc.constant(false), weight: 4 },
                { arbitrary: fc.constant(true), weight: 1 },
            ),
            key: fc.constantFrom('k1' as const, 'k2' as const),
            op: fc.constant('control' as const),
            value: fc.nat(2),
        }),
        weight: 6,
    },
    { arbitrary: fc.constant({ op: 'poll' as const }), weight: 5 },
    { arbitrary: fc.constant({ op: 'wait' as const }), weight: 2 },
    { arbitrary: fc.constant({ op: 'stop' as const }), weight: 1 },
    {
        arbitrary: fc.record({
            op: fc.constant('star' as const),
            source: fc.constantFrom<Source>('a', 'a', 'b', UNTITLED),
        }),
        weight: 3,
    },
    {
        arbitrary: fc.record({
            op: fc.constant('restore' as const),
            pick: fc.nat(20),
            source: fc.constantFrom<Source>('a', 'a', 'b', UNTITLED),
        }),
        weight: 3,
    },
    {
        arbitrary: fc.record({
            op: fc.constant('undoRestore' as const),
            source: fc.constantFrom<Source>('a', 'a', 'b', UNTITLED),
        }),
        weight: 2,
    },
    { arbitrary: fc.constant({ op: 'saveUntitled' as const }), weight: 1 },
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

async function runScenario(ops: Op[]): Promise<void> {
    vi.clearAllTimers();
    const {
        cancel,
        clear,
        committed,
        land,
        moveSlider,
        playedRuns,
        submit,
        updateIds,
    } = playedRunsWithEngine();
    const store = new MemoryStore();
    const recorder = new HistoryRecorder({
        playedRuns,
        transport: () => ({ bar: 3, bpm: 120 }),
    });
    recorder.setStore(store);
    const access = localHistory(recorder);
    const events: ModelEvent[] = [];
    const files = new Map<string, string>(Object.entries(FILES));
    const fileOf = (source: string) => files.get(source) ?? source;
    let key: string | null | undefined;
    playedRuns.watchPlayed((played: PlayedSubmission | null, revised) =>
        events.push({
            control: revised ? key : undefined,
            kind: 'played',
            played: played && {
                file: fileOf(played.sourceId!),
                source: played.source,
                updateId: played.updateId,
            },
            ts: Date.now(),
        }),
    );
    let nextId = 1;
    let nextRestore = 0;
    /** The restores of each buffer not undone, oldest first, as its undo stack has them. */
    const restored = new Map<string, { id: string; restore: number }[]>();
    /** The run waiting to land; a newer one takes its place. */
    let waiting: { id: number; source: string } | null = null;

    for (const op of ops) {
        switch (op.op) {
            case 'run': {
                let { snapshots } = committed.registryFor(
                    op.source,
                    updateIds().cancelled,
                );
                if (snapshots.size === 0) {
                    snapshots = INITIAL;
                }
                op.slots.forEach((id, i) => {
                    snapshots = withSlot(
                        snapshots,
                        id,
                        textOf(id, op.values[i]),
                    );
                });
                const id = nextId++;
                recorder.noteSubmitted(id, {
                    filePath: files.get(op.source),
                    sourceId: op.source,
                });
                submit(id, snapshots, op.source);
                events.push({
                    file: fileOf(op.source),
                    kind: 'submitted',
                    updateId: id,
                });
                waiting = { id, source: op.source };
                break;
            }
            case 'settle': {
                if (waiting !== null) {
                    (op.applied ? land : cancel)(waiting.id);
                    waiting = null;
                }
                break;
            }
            case 'control':
                key = op.codeOnly ? null : op.key;
                recorder.controlEdit({ key }, () =>
                    moveSlider(op.key, op.value),
                );
                key = undefined;
                break;
            case 'poll':
                await vi.advanceTimersByTimeAsync(POLL_STEP_MS);
                break;
            case 'wait':
                await vi.advanceTimersByTimeAsync(WAIT_MS);
                break;
            case 'stop':
                clear();
                waiting = null;
                break;
            case 'star': {
                const file = fileOf(op.source);
                const starring = recorder.star(file, '', undefined);
                const held = playedRuns.waiting()?.updateId ?? null;
                const isHeld = waiting?.source === op.source;
                events.push({
                    file,
                    kind: 'star',
                    waiting: isHeld ? held : null,
                });
                await starring;
                break;
            }
            case 'restore': {
                const file = fileOf(op.source);
                const ids = store.updateIds(file);
                if (ids.length === 0) {
                    break;
                }
                const index = op.pick % ids.length;
                const restore = nextRestore++;
                await access.restore(file, ids[index]);
                events.push({ file, index, kind: 'restored', restore });
                restored.set(op.source, [
                    ...(restored.get(op.source) ?? []),
                    { id: ids[index], restore },
                ]);
                break;
            }
            case 'undoRestore': {
                const file = fileOf(op.source);
                const last = restored.get(op.source)?.pop();
                if (last) {
                    await access.undoRestore(file, last.id);
                    events.push({
                        file,
                        kind: 'undone',
                        restore: last.restore,
                    });
                }
                break;
            }
            case 'saveUntitled':
                if (!files.has(UNTITLED)) {
                    playedRuns.check();
                    files.set(UNTITLED, SAVED_AS);
                    events.push({
                        from: UNTITLED,
                        kind: 'saved',
                        to: SAVED_AS,
                    });
                    recorder.noteUntitledSaved(UNTITLED, SAVED_AS);
                }
                break;
        }
        await drain();
    }
    await recorder.flush();
    expect(store.updates()).toEqual(recorderModel(events, CONTROL_WINDOW_MS));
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

describe('HistoryRecorder', () => {
    it('records one update per change in what plays and stars the right one, as the model does', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(opArb, { maxLength: 60, minLength: 20, size: 'max' }),
                runScenario,
            ),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    }, 600_000);
});
