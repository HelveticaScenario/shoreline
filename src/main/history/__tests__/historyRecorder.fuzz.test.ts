import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayedSubmission } from '../../committedSlots';
import type { CommittedSlot } from '../../dsl/slotRegistry';
import {
    assembleSnapshots,
    playedRunsWithEngine,
    slot,
    sliderText,
    snapshotsOf,
} from '../../__tests__/playedRunsFixture';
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
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 60);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** Buffers by source id: two files and an untitled buffer. */
const FILES: Record<string, string | undefined> = {
    a: '/ws/a.sl',
    b: '/ws/b.sl',
    u: undefined,
};
const SLOTS = ['x', 'y', 'const:k1', 'const:k2'];
/** Slot `id` holding `value`: a slider for a `const`, else plain text. */
const textOf = (id: string, value: number) =>
    id.startsWith('const:')
        ? sliderText(id.slice('const:'.length), value)
        : `${id}=${value}`;
const INITIAL = snapshotsOf(
    Object.fromEntries(SLOTS.map((id) => [id, textOf(id, 0)])),
);
const DISK = new Map([
    ['/ws/a.sl', assembleSnapshots(INITIAL)],
    ['/ws/b.sl', 'on disk'],
]);
/** Steps that never sum to the control window, so no edit lands on its edge. */
const POLL_STEP_MS = 251;
const WAIT_MS = 3_001;

type Op =
    | {
          op: 'run';
          source: string;
          slots: string[];
          values: number[];
      }
    | { op: 'settle'; applied: boolean }
    | { op: 'control'; key: 'k1' | 'k2'; value: number; codeOnly: boolean }
    | { op: 'poll' }
    | { op: 'wait' }
    | { op: 'stop' }
    | { op: 'save'; source: 'a' | 'b'; playing: boolean; text: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            op: fc.constant('run' as const),
            slots: fc.subarray(SLOTS, { minLength: 1 }),
            source: fc.constantFrom('a', 'a', 'b', 'u'),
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
            op: fc.constant('save' as const),
            playing: fc.boolean(),
            source: fc.constantFrom('a' as const, 'b' as const),
            text: fc.nat(2),
        }),
        weight: 2,
    },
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
    const store = new MemoryStore(DISK);
    const recorder = new HistoryRecorder({
        playedRuns,
        transport: () => ({ bar: 3, bpm: 120 }),
    });
    recorder.setStore(store);
    const events: ModelEvent[] = [];
    /** The file of each buffer as the recorder knows it: a run names it, and saving an untitled one. */
    const files = new Map<string, string | undefined>();
    let key: string | null | undefined;
    playedRuns.watchPlayed((played: PlayedSubmission | null, revised) =>
        events.push({
            control: revised ? key : undefined,
            kind: 'played',
            played: played && {
                file: played.sourceId ? files.get(played.sourceId) : undefined,
                source: played.source,
            },
            ts: Date.now(),
        }),
    );
    let nextId = 1;
    /** The run waiting to land; a newer one takes its place. */
    let waiting: number | null = null;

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
                files.set(op.source, FILES[op.source]);
                recorder.noteSubmitted(id, {
                    filePath: FILES[op.source],
                    sourceId: op.source,
                });
                submit(id, snapshots, op.source);
                waiting = id;
                break;
            }
            case 'settle': {
                if (waiting !== null) {
                    (op.applied ? land : cancel)(waiting);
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
            case 'save': {
                const playing = playedRuns.played();
                const text =
                    op.playing && playing ? playing.source : `saved ${op.text}`;
                const file = FILES[op.source]!;
                // Half the saves are of the untitled buffer, once it ran.
                if (
                    op.playing &&
                    files.has('u') &&
                    files.get('u') === undefined
                ) {
                    files.set('u', file);
                    if (playing?.sourceId === 'u') {
                        events.push({
                            control: undefined,
                            kind: 'played',
                            played: { file, source: playing.source },
                            ts: Date.now(),
                        });
                    }
                    recorder.noteUntitledSaved('u', file);
                }
                events.push({
                    file,
                    kind: 'save',
                    text,
                    ts: Date.now(),
                });
                recorder.noteSave(file, text);
                break;
            }
        }
        await drain();
    }
    await recorder.flush();
    const expected = recorderModel(events, DISK, CONTROL_WINDOW_MS);
    expect(store.written('u')).toEqual(expected.updates);
    expect(store.written('s')).toEqual(expected.saves);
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
    it('records one update per change in what plays and every save, as the model does', async () => {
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
