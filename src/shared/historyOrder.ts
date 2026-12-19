/** A history node as it is ordered: by its time, then its id. */
export interface Stamped {
    id: string;
    ts: number;
}

/** Orders nodes by `(ts, id)`, oldest first: the order last-writer-wins folds by. */
export function compareStamps(a: Stamped, b: Stamped): number {
    return a.ts !== b.ts ? a.ts - b.ts : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A binary heap that pops the newest node by `(ts, id)`. */
class NewestHeap<T extends Stamped> {
    private readonly items: T[] = [];

    get size(): number {
        return this.items.length;
    }

    push(node: T): void {
        const { items } = this;
        items.push(node);
        let i = items.length - 1;
        while (i > 0) {
            const up = (i - 1) >> 1;
            if (compareStamps(items[i], items[up]) <= 0) {
                break;
            }
            [items[i], items[up]] = [items[up], items[i]];
            i = up;
        }
    }

    pop(): T {
        const { items } = this;
        const top = items[0];
        const last = items.pop()!;
        if (items.length > 0) {
            items[0] = last;
            let i = 0;
            while (true) {
                const l = 2 * i + 1;
                const r = l + 1;
                let best = i;
                if (
                    l < items.length &&
                    compareStamps(items[l], items[best]) > 0
                ) {
                    best = l;
                }
                if (
                    r < items.length &&
                    compareStamps(items[r], items[best]) > 0
                ) {
                    best = r;
                }
                if (best === i) {
                    break;
                }
                [items[i], items[best]] = [items[best], items[i]];
                i = best;
            }
        }
        return top;
    }
}

/**
 * Orders `nodes` newest first by `(ts, id)`, except that a node waits until
 * every node following it has been listed, so a clock that ran backwards
 * never lists a node above one that follows it. `earlierOf` names the nodes
 * a node follows, as given by `distinctEarlier`. A cycle, which no history
 * holds, is broken at its newest node.
 */
export function newestFirst<T extends Stamped>(
    nodes: readonly T[],
    earlierOf: (node: T) => readonly string[],
): T[] {
    const later = new Map<string, number>();
    for (const node of nodes) {
        for (const id of earlierOf(node)) {
            later.set(id, (later.get(id) ?? 0) + 1);
        }
    }
    const ready = new NewestHeap<T>();
    const waiting = new Map<string, T>();
    for (const node of nodes) {
        if (later.has(node.id)) {
            waiting.set(node.id, node);
        } else {
            ready.push(node);
        }
    }
    const order: T[] = [];
    while (order.length < nodes.length) {
        if (ready.size === 0) {
            let next: T | null = null;
            for (const node of waiting.values()) {
                if (!next || compareStamps(node, next) > 0) {
                    next = node;
                }
            }
            waiting.delete(next!.id);
            ready.push(next!);
        }
        const node = ready.pop();
        order.push(node);
        for (const id of earlierOf(node)) {
            const left = later.get(id)! - 1;
            later.set(id, left);
            const waiter = waiting.get(id);
            if (left === 0 && waiter) {
                waiting.delete(id);
                ready.push(waiter);
            }
        }
    }
    return order;
}

/** `ids` without repeats, `self` or ids not among `known`, in order. */
export function distinctEarlier(
    ids: readonly string[],
    self: string,
    known: ReadonlySet<string>,
): string[] {
    return [...new Set(ids.filter((id) => id !== self && known.has(id)))];
}
