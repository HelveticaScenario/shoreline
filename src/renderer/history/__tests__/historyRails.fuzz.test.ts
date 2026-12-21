import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { layoutRails, type RailLayout, type RailNode } from '../historyRails';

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
const params = { numRuns: NUM_RUNS, path: PATH, seed: SEED };

/**
 * A history DAG: node `i` follows up to `maxParents` earlier nodes, and its
 * timestamp is drawn from a few values in any order, so clocks that ran
 * backwards and ties broken by id both occur.
 */
const dagArb = (maxParents: number): fc.Arbitrary<RailNode[]> =>
    fc
        .array(
            fc.record({
                parents: fc.uniqueArray(fc.nat(40), { maxLength: maxParents }),
                ts: fc.integer({ max: 6, min: 0 }),
            }),
            { maxLength: 30, minLength: 1 },
        )
        .map((drafts) =>
            drafts.map((draft, i) => ({
                id: `n${String(i).padStart(2, '0')}`,
                parents:
                    i === 0
                        ? []
                        : draft.parents.map(
                              (p) => `n${String(p % i).padStart(2, '0')}`,
                          ),
                ts: draft.ts,
            })),
        );

const tipsOf = (nodes: RailNode[]) => {
    const followed = new Set(nodes.flatMap((n) => n.parents));
    return nodes.filter((n) => !followed.has(n.id)).length;
};

/**
 * Every parent edge runs from its child's row down to its parent's row on
 * one lane, and every line crossing a row belongs to such an edge.
 */
function checkEdges(nodes: RailNode[], layout: RailLayout): void {
    const index = new Map(layout.rows.map((row, i) => [row.id, i]));
    const crossing = layout.rows.map(() => new Set<number>());
    for (const node of nodes) {
        const from = index.get(node.id)!;
        const child = layout.rows[from];
        for (const parent of new Set(node.parents)) {
            const to = index.get(parent)!;
            expect(to, `${parent} lists below ${node.id}`).toBeGreaterThan(
                from,
            );
            const lane = child.out.find(
                (l) =>
                    layout.rows
                        .slice(from + 1, to)
                        .every((row) => row.through.includes(l)) &&
                    layout.rows[to].into.includes(l),
            );
            expect(lane, `edge ${node.id} -> ${parent}`).toBeDefined();
            for (let r = from + 1; r < to; r++) {
                crossing[r].add(lane!);
            }
        }
    }
    layout.rows.forEach((row, r) => {
        expect(new Set(row.through), `lines crossing ${row.id}`).toEqual(
            crossing[r],
        );
        expect(row.out.length).toBe(new Set(row.out).size);
    });
}

function checkLanes(layout: RailLayout): void {
    for (const row of layout.rows) {
        const lanes = [row.lane, ...row.into, ...row.through, ...row.out];
        expect(Math.max(...lanes)).toBeLessThan(layout.width);
        expect(row.through).not.toContain(row.lane);
        expect(row.into.length === 0 || row.into[0] === row.lane).toBe(true);
    }
}

describe('layoutRails', () => {
    it('joins every edge and needs no more lanes than tips on a tree', async () => {
        await fc.assert(
            fc.property(dagArb(1), (nodes) => {
                const layout = layoutRails(nodes);
                expect(layout.rows.map((r) => r.id).sort()).toEqual(
                    nodes.map((n) => n.id).sort(),
                );
                checkEdges(nodes, layout);
                checkLanes(layout);
                expect(layout.width).toBeLessThanOrEqual(tipsOf(nodes));
            }),
            params,
        );
    });

    it('opens a lane only for a tip or a further parent', async () => {
        await fc.assert(
            fc.property(dagArb(3), (nodes) => {
                const layout = layoutRails(nodes);
                checkEdges(nodes, layout);
                checkLanes(layout);
                const further = nodes.reduce(
                    (sum, n) => sum + Math.max(0, new Set(n.parents).size - 1),
                    0,
                );
                expect(layout.width).toBeLessThanOrEqual(
                    tipsOf(nodes) + further,
                );
            }),
            params,
        );
    });

    it('depends only on the set of nodes', async () => {
        await fc.assert(
            fc.property(
                dagArb(2).chain((nodes) =>
                    fc.tuple(
                        fc.constant(nodes),
                        fc.shuffledSubarray(nodes, {
                            maxLength: nodes.length,
                            minLength: nodes.length,
                        }),
                    ),
                ),
                ([nodes, shuffled]) => {
                    expect(layoutRails(shuffled)).toEqual(layoutRails(nodes));
                },
            ),
            params,
        );
    });

    it('lists newest first by (ts, id) where no edge forbids it', async () => {
        await fc.assert(
            fc.property(dagArb(0), (nodes) => {
                const order = layoutRails(nodes).rows.map((r) => r.id);
                const expected = [...nodes]
                    .sort((a, b) =>
                        a.ts !== b.ts ? b.ts - a.ts : a.id < b.id ? 1 : -1,
                    )
                    .map((n) => n.id);
                expect(order).toEqual(expected);
            }),
            params,
        );
    });

    it('ignores parents outside the layout and lays a branch beside its trunk', () => {
        const layout = layoutRails([
            { id: 'root', parents: ['gone'], ts: 0 },
            { id: 'a', parents: ['root'], ts: 1 },
            { id: 'b', parents: ['a'], ts: 2 },
            { id: 'fork', parents: ['a'], ts: 3 },
        ]);
        expect(layout).toEqual({
            rows: [
                { id: 'fork', into: [], lane: 0, out: [0], through: [] },
                { id: 'b', into: [], lane: 1, out: [1], through: [0] },
                { id: 'a', into: [0, 1], lane: 0, out: [0], through: [] },
                { id: 'root', into: [0], lane: 0, out: [], through: [] },
            ],
            width: 2,
        });
    });
});
