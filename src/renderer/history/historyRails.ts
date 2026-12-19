import { distinctEarlier, newestFirst } from '../../shared/historyOrder';

/** A node of a history DAG as the rails lay it out. */
export interface RailNode {
    id: string;
    ts: number;
    /** Nodes this one follows; ids missing from the layout are ignored. */
    parents: readonly string[];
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
    /** Lanes leaving the node downwards, one per parent in order. */
    out: number[];
}

export interface RailLayout {
    /** Newest first; a node always lists above the nodes it follows. */
    rows: RailRow[];
    /** The number of lanes the widest row needs. */
    width: number;
}

/**
 * Lays the DAG of `nodes` out on lanes, newest first. A node continues the
 * leftmost lane waiting for it, or opens the leftmost free lane when nothing
 * follows it; its first parent continues its lane and each further parent
 * joins a lane already waiting for it or opens one. A lane frees when it
 * reaches its node, so the layout needs no more lanes than the DAG has tips
 * plus further parents, and it depends only on the set of nodes.
 */
export function layoutRails(nodes: readonly RailNode[]): RailLayout {
    const ids = new Set(nodes.map((n) => n.id));
    const parentsOf = new Map<string, string[]>();
    for (const node of nodes) {
        parentsOf.set(node.id, distinctEarlier(node.parents, node.id, ids));
    }
    const lanes: (string | null)[] = [];
    const freeLane = (): number => {
        const free = lanes.indexOf(null);
        return free === -1 ? lanes.push(null) - 1 : free;
    };
    const rows: RailRow[] = [];
    let width = 0;
    for (const node of newestFirst(nodes, (n) => parentsOf.get(n.id)!)) {
        const into: number[] = [];
        const through: number[] = [];
        lanes.forEach((expects, i) => {
            if (expects === node.id) {
                into.push(i);
            } else if (expects !== null) {
                through.push(i);
            }
        });
        const lane = into[0] ?? freeLane();
        for (const i of into) {
            lanes[i] = null;
        }
        const out: number[] = [];
        for (const [k, parent] of parentsOf.get(node.id)!.entries()) {
            const joined = k === 0 ? -1 : lanes.indexOf(parent);
            const target = k === 0 ? lane : joined === -1 ? freeLane() : joined;
            lanes[target] = parent;
            out.push(target);
        }
        width = Math.max(width, lanes.length, lane + 1);
        while (lanes.length > 0 && lanes.at(-1) === null) {
            lanes.pop();
        }
        rows.push({ id: node.id, into, lane, out, through });
    }
    return { rows, width };
}
