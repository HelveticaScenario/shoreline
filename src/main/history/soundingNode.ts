import type { HeadNode } from './historyRecorderTypes';
import type { PatchHistory } from './historyStore';

interface Sounding {
    history: PatchHistory;
    node: HeadNode;
}

/**
 * The update the engine plays, in the history it belongs to. A move calls
 * `moved` with each history whose view it changes, as an audition of a node
 * or a run of its head's text writes no record that would tell the window.
 */
export class SoundingNode {
    private current: Sounding | null = null;

    constructor(private readonly moved: (history: PatchHistory) => void) {}

    get(): Sounding | null {
        return this.current;
    }

    /** The node of `history` that plays, or null when it plays none of it. */
    in(history: PatchHistory): HeadNode | null {
        return this.current?.history === history ? this.current.node : null;
    }

    set(next: Sounding | null): void {
        const prev = this.current;
        this.current = next;
        if (
            prev?.history === next?.history &&
            prev?.node.id === next?.node.id
        ) {
            return;
        }
        if (prev && prev.history !== next?.history) {
            this.moved(prev.history);
        }
        if (next) {
            this.moved(next.history);
        }
    }
}
