import { headOf, type HeadNode } from './historyHeads';
import type { PatchHistory } from './openHistory';

/**
 * A restore of `node`, which a run submitted after run `after` follows, up to
 * run `until` once the restore was undone.
 */
interface Restore {
    node: HeadNode;
    after: number;
    until?: number;
}

/** The restores of each history that a run may still follow. */
export class Restores {
    /** Each history's, oldest first. */
    private readonly byHistory = new WeakMap<PatchHistory, Restore[]>();

    private of(history: PatchHistory): Restore[] {
        return this.byHistory.get(history) ?? [];
    }

    /** Notes that `node` was restored after run `after` was submitted. */
    add(history: PatchHistory, node: HeadNode, after: number): void {
        this.byHistory.set(history, [
            ...this.of(history),
            { after, node: headOf(node) },
        ]);
    }

    /**
     * Takes back the last restore of node `id`, and any after it, once run
     * `until` was submitted. That run, or one before it, still follows it.
     */
    undo(history: PatchHistory, id: string, until: number): void {
        const restores = this.of(history);
        const at = restores.findLastIndex(
            (restore) => restore.until === undefined && restore.node.id === id,
        );
        if (at === -1) {
            return;
        }
        for (const restore of restores.slice(at)) {
            restore.until ??= until;
        }
    }

    /** The restored update the next run follows, or undefined when it follows the last played. */
    standing(history: PatchHistory): HeadNode | undefined {
        return this.of(history).findLast(({ until }) => until === undefined)
            ?.node;
    }

    /**
     * The update that stood restored when run `updateId`, which just landed,
     * was submitted, or undefined when none did. No later run follows it.
     */
    take(history: PatchHistory, updateId: number): HeadNode | undefined {
        const restores = this.of(history);
        this.byHistory.set(
            history,
            restores.filter(({ after }) => after >= updateId),
        );
        return restores.findLast(
            ({ after, until = Infinity }) =>
                after < updateId && updateId <= until,
        )?.node;
    }
}
