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

/** A history: node `i` follows an earlier node or none, stamped after it. */
const treeArb: fc.Arbitrary<RailNode[]> = fc
    .array(
        fc.record({
            after: fc.integer({ max: 3, min: 1 }),
            prev: fc.option(fc.nat(40), { freq: 8, nil: null }),
        }),
        { maxLength: 30, minLength: 1 },
    )
    .map((drafts) => {
        const nodes: RailNode[] = [];
        drafts.forEach(({ after, prev }, i) => {
            const parent = prev === null || i === 0 ? null : nodes[prev % i];
            nodes.push({
                id: `n${String(i).padStart(2, '0')}`,
                prev: parent?.id ?? null,
                ts: (parent?.ts ?? 0) + after,
            });
        });
        return nodes;
    });

const tipsOf = (nodes: RailNode[]) => {
    const followed = new Set(nodes.map((n) => n.prev));
    return nodes.filter((n) => !followed.has(n.id)).length;
};

/**
 * Every edge runs from its node's row down to the row of the node it follows
 * on one lane, and every line crossing a row belongs to such an edge.
 */
function checkEdges(nodes: RailNode[], layout: RailLayout): void {
    const index = new Map(layout.rows.map((row, i) => [row.id, i]));
    const crossing = layout.rows.map(() => new Set<number>());
    for (const { id, prev } of nodes) {
        const from = index.get(id)!;
        const { continues, lane } = layout.rows[from];
        expect(continues).toBe(prev !== null);
        if (prev === null) {
            continue;
        }
        const to = index.get(prev)!;
        expect(to, `${prev} lists below ${id}`).toBeGreaterThan(from);
        expect(layout.rows[to].into).toContain(lane);
        for (let r = from + 1; r < to; r++) {
            crossing[r].add(lane);
        }
    }
    layout.rows.forEach((row, r) => {
        expect(new Set(row.through), `lines crossing ${row.id}`).toEqual(
            crossing[r],
        );
    });
}

function checkLanes(layout: RailLayout): void {
    for (const row of layout.rows) {
        const lanes = [row.lane, ...row.into, ...row.through];
        expect(Math.max(...lanes)).toBeLessThan(layout.width);
        expect(row.through).not.toContain(row.lane);
        expect(row.into.length === 0 || row.into[0] === row.lane).toBe(true);
    }
}

describe('layoutRails', () => {
    it('joins every edge and needs no more lanes than branches', async () => {
        await fc.assert(
            fc.property(treeArb, (nodes) => {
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

    it('depends only on the set of nodes', async () => {
        await fc.assert(
            fc.property(
                treeArb.chain((nodes) =>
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

    it('ignores a node outside the layout and lays a branch beside its trunk', () => {
        const layout = layoutRails([
            { id: 'root', prev: 'gone', ts: 0 },
            { id: 'a', prev: 'root', ts: 1 },
            { id: 'b', prev: 'a', ts: 2 },
            { id: 'fork', prev: 'a', ts: 3 },
        ]);
        expect(layout).toEqual({
            rows: [
                { continues: true, id: 'fork', into: [], lane: 0, through: [] },
                { continues: true, id: 'b', into: [], lane: 1, through: [0] },
                {
                    continues: true,
                    id: 'a',
                    into: [0, 1],
                    lane: 0,
                    through: [],
                },
                {
                    continues: false,
                    id: 'root',
                    into: [0],
                    lane: 0,
                    through: [],
                },
            ],
            width: 2,
        });
    });
});
