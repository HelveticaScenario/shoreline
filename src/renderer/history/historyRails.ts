import { compareStamps, type Stamped } from '../../shared/historyOrder';

/** A node of a history as the rails lay it out. */
export interface RailNode extends Stamped {
    /** The node this one follows; one missing from the layout is ignored. */
    prev: string | null;
}

/**
 * One row of the rails: the node sits on `lane`. Lanes are numbered from the
 * left and keep their number from row to row, so a line leaving the bottom of
 * one row on lane `n` enters the top of the next on lane `n`.
 */
export interface RailRow {
    id: string;
    lane: number;
    /** Lanes entering from above that end at the node. */
    into: number[];
    /** Lanes crossing the row without touching the node. */
    through: number[];
    /** The node's lane leaves it downwards, to the node it follows. */
    continues: boolean;
}

export interface RailLayout {
    /** Newest first. */
    rows: RailRow[];
    /** The number of lanes the widest row needs. */
    width: number;
}

/** `nodes` newest first; a node is stamped after the one it follows, so it lists above it. */
export const newestFirst = <T extends Stamped>(nodes: readonly T[]): T[] =>
    [...nodes].sort((a, b) => compareStamps(b, a));

/**
 * Lays `nodes` out on lanes, newest first. A node continues the leftmost
 * lane waiting for it, or opens the leftmost free lane when nothing follows
 * it. A lane frees when it reaches its first node, so the layout needs no
 * more lanes than there are branches.
 */
export function layoutRails(nodes: readonly RailNode[]): RailLayout {
    const ids = new Set(nodes.map((n) => n.id));
    /** The node each lane leads down to, or null while it is free. */
    const lanes: (string | null)[] = [];
    let width = 0;
    const rows = newestFirst(nodes).map(({ id, prev }): RailRow => {
        const into: number[] = [];
        const through: number[] = [];
        lanes.forEach((next, lane) => {
            if (next === id) {
                into.push(lane);
                lanes[lane] = null;
            } else if (next !== null) {
                through.push(lane);
            }
        });
        const free = lanes.indexOf(null);
        const lane = into[0] ?? (free === -1 ? lanes.length : free);
        const continues = prev !== null && ids.has(prev);
        lanes[lane] = continues ? prev : null;
        width = Math.max(width, lanes.length);
        return { continues, id, into, lane, through };
    });
    return { rows, width };
}
