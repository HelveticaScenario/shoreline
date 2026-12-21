import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { foldHistory } from '../historyFold';
import {
    parseLines,
    serialize,
    type HistoryRecord,
    type TagRecord,
} from '../historyRecords';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 200);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const NODES = ['n0', 'n1', 'n2', 'n3', 'n4'];
const NAMES = ['intro', 'drop', 'x'];
/** Few timestamps, so ties fall to the id. */
const ts = fc.integer({ max: 4, min: 0 });

type Draft =
    | { t: 'u'; parents: number[]; ts: number }
    | { t: 's'; prev: number | null; ts: number }
    | {
          t: 'tag';
          ts: number;
          op: 'set' | 'del';
          kind: TagRecord['kind'];
          name: string;
          node: string;
      }
    | { t: 'path'; ts: number; path: string };

const draftArb: fc.Arbitrary<Draft> = fc.oneof(
    fc.record({
        parents: fc.array(fc.nat(10), { maxLength: 2 }),
        t: fc.constant('u' as const),
        ts,
    }),
    fc.record({
        prev: fc.option(fc.nat(10), { nil: null }),
        t: fc.constant('s' as const),
        ts,
    }),
    fc.record({
        kind: fc.constantFrom('label', 'star', 'scene'),
        name: fc.constantFrom(...NAMES),
        node: fc.constantFrom(...NODES),
        op: fc.constantFrom('set', 'del'),
        t: fc.constant('tag' as const),
        ts,
    }),
    fc.record({
        path: fc.constantFrom('a.sl', 'b/a.sl', 'c.sl'),
        t: fc.constant('path' as const),
        ts,
    }),
);

/** Records with distinct ids, update parents and save prevs pointing at earlier ones. */
function build(drafts: Draft[]): HistoryRecord[] {
    const updates: string[] = [];
    const saves: string[] = [];
    return drafts.map((draft, index): HistoryRecord => {
        const id = `r${String(index).padStart(2, '0')}`;
        switch (draft.t) {
            case 'u': {
                const p = [
                    ...new Set(
                        draft.parents
                            .filter((i) => i < updates.length)
                            .map((i) => updates[i]),
                    ),
                ];
                updates.push(id);
                return { facets: [], id, p, src: id, t: 'u', ts: draft.ts };
            }
            case 's': {
                const prev =
                    draft.prev !== null && draft.prev < saves.length
                        ? saves[draft.prev]
                        : null;
                saves.push(id);
                return { id, prev, src: id, t: 's', ts: draft.ts };
            }
            case 'tag': {
                const { kind, name, node, op } = draft;
                return kind === 'scene' && op === 'del'
                    ? { id, kind, name, op, t: 'tag', ts: draft.ts }
                    : { id, kind, name, node, op, t: 'tag', ts: draft.ts };
            }
            case 'path':
                return { id, path: draft.path, t: 'path', ts: draft.ts };
        }
    });
}

const byStamp = (a: HistoryRecord, b: HistoryRecord) =>
    a.ts - b.ts || (a.id < b.id ? -1 : 1);

/** Replays tags and paths oldest first: the last writer stands. */
function lastWriterModel(records: HistoryRecord[]) {
    const labels = new Map<string, Set<string>>();
    const stars = new Map<string, Set<string>>();
    const scenes = new Map<string, string>();
    let path: string | null = null;
    for (const record of [...records].sort(byStamp)) {
        if (record.t === 'path') {
            path = record.path;
        } else if (record.t === 'tag' && record.kind === 'scene') {
            if (record.op === 'set') {
                scenes.set(record.name, record.node!);
            } else {
                scenes.delete(record.name);
            }
        } else if (record.t === 'tag') {
            const sets = record.kind === 'star' ? stars : labels;
            const names = sets.get(record.node!) ?? new Set();
            if (record.op === 'set') {
                names.add(record.name);
            } else {
                names.delete(record.name);
            }
            sets.set(record.node!, names);
        }
    }
    return {
        labels: new Map(
            [...labels]
                .filter(([, names]) => names.size > 0)
                .map(([node, names]) => [node, [...names].sort()]),
        ),
        path,
        scenes,
        stars: new Set(
            [...stars].filter(([, names]) => names.size > 0).map(([n]) => n),
        ),
    };
}

function tipsModel(records: HistoryRecord[], t: 'u' | 's'): string[] {
    const nodes = records.filter((r) => r.t === t);
    const followed = new Set(
        records.flatMap((r) =>
            r.t === 'u' ? r.p : r.t === 's' && r.prev ? [r.prev] : [],
        ),
    );
    return nodes
        .filter((r) => !followed.has(r.id))
        .sort(byStamp)
        .map((r) => r.id);
}

/** One machine's copy: a subset of the records, shuffled, some written twice. */
const machineArb = (count: number) =>
    fc.record({
        dupes: fc.array(fc.nat(Math.max(0, count - 1)), { maxLength: 4 }),
        keep: fc.array(fc.boolean(), { maxLength: count, minLength: count }),
        order: fc.array(fc.nat(), { maxLength: count, minLength: count }),
    });

function copyOf(
    records: HistoryRecord[],
    {
        dupes,
        keep,
        order,
    }: { dupes: number[]; keep: boolean[]; order: number[] },
): HistoryRecord[] {
    const kept = records
        .map((record, i) => ({ key: order[i], record }))
        .filter((_, i) => keep[i])
        .sort((a, b) => a.key - b.key)
        .map(({ record }) => record);
    return [...kept, ...dupes.map((i) => records[i]).filter(Boolean)];
}

const scenarioArb = fc
    .array(draftArb, { maxLength: 24, minLength: 1 })
    .chain((drafts) =>
        fc.record({
            a: machineArb(drafts.length),
            b: machineArb(drafts.length),
            drafts: fc.constant(drafts),
            torn: fc.boolean(),
        }),
    );

describe('foldHistory', () => {
    it('folds any union of two machines’ copies like their distinct records', async () => {
        await fc.assert(
            fc.property(scenarioArb, ({ a, b, drafts, torn }) => {
                const records = build(drafts);
                const left = copyOf(records, a);
                const right = copyOf(records, b);
                // Git's union merge keeps both sides' lines; a torn line on
                // one side stays a line of its own.
                const text =
                    left.map(serialize).join('') +
                    (torn ? '{"t":"u","id":"torn","p":[\n' : '') +
                    right.map(serialize).join('');
                const merged = parseLines(text);
                const distinct = [
                    ...new Map(
                        [...left, ...right].map((r) => [r.id, r]),
                    ).values(),
                ];

                const folded = foldHistory(merged);
                expect(folded).toEqual(foldHistory(distinct));
                expect(folded).toEqual(foldHistory([...distinct].reverse()));

                const model = lastWriterModel(distinct);
                expect(folded.path).toBe(model.path);
                expect(folded.labels).toEqual(model.labels);
                expect(folded.stars).toEqual(model.stars);
                expect(folded.scenes).toEqual(model.scenes);
                expect(folded.updateTips).toEqual(tipsModel(distinct, 'u'));
                expect(folded.saveTips).toEqual(tipsModel(distinct, 's'));
            }),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    });
});
