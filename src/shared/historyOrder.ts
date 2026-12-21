/** A history node as it is ordered: by its time, then its id. */
export interface Stamped {
    id: string;
    ts: number;
}

/** Orders nodes by `(ts, id)`, oldest first: the order last-writer-wins folds by. */
export function compareStamps(a: Stamped, b: Stamped): number {
    return a.ts !== b.ts ? a.ts - b.ts : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
